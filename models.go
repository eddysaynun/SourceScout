package main

import (
	"context"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"sync"
)

var modelName = regexp.MustCompile(`^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$`)

func (e *Engine) hf(ctx context.Context, q Query) ([]Item, error) {
	return e.models(ctx, q, "https://huggingface.co/", e.hfExact, e.hfSearch)
}
func (e *Engine) ms(ctx context.Context, q Query) ([]Item, error) {
	return e.models(ctx, q, "https://modelscope.cn/models/", e.msExact, e.msSearch)
}

type modelSearch func(context.Context, string, string) ([]string, error)

// An owner/name can be an exact repo or a family prefix. Never request a
// returned path until both the owner and repository have been validated.
func (e *Engine) models(ctx context.Context, q Query, base string, exact fetcher, search modelSearch) ([]Item, error) {
	owner, name, full := strings.Cut(q.Q, "/")
	if full && pathID.MatchString(q.Q) {
		items, err := exact(ctx, q)
		if len(items) > 0 || (err != upstreamStatus(401) && err != upstreamStatus(404)) {
			return items, err
		}
	} else if modelName.MatchString(q.Q) {
		owner, name = "", q.Q
	} else {
		return nil, fmt.Errorf("expected model name or org/model")
	}
	ids, err := search(ctx, owner, name)
	if err != nil {
		return nil, err
	}
	var items []Item
	seen := map[string]bool{}
	for _, id := range ids {
		ns, repo, _ := strings.Cut(id, "/")
		if !pathID.MatchString(id) || (owner != "" && !strings.EqualFold(ns, owner)) ||
			!strings.Contains(strings.ToLower(repo), strings.ToLower(name)) || seen[id] {
			continue
		}
		seen[id] = true
		items = append(items, item(id, base+id, "model", "metadata"))
		if len(items) == 6 {
			break
		}
	}
	if !q.Verify || len(items) == 0 {
		return items, nil
	}
	// Retain search results if a metadata request is unavailable.
	var wg sync.WaitGroup
	limit := make(chan struct{}, 3)
	for i := range items {
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case limit <- struct{}{}:
				defer func() { <-limit }()
			case <-ctx.Done():
				return
			}
			lookup := q
			lookup.Q = items[i].Title
			if rows, _ := exact(ctx, lookup); len(rows) > 0 {
				items[i] = rows[0]
			}
		}()
	}
	wg.Wait()
	return items, nil
}

func (e *Engine) hfSearch(ctx context.Context, owner, name string) ([]string, error) {
	params := url.Values{"search": {name}, "limit": {"6"}, "sort": {"downloads"}, "direction": {"-1"}}
	if owner != "" {
		params.Set("author", owner)
	}
	var hits []struct{ ID string }
	if err := e.read(ctx, "https://huggingface.co/api/models?"+params.Encode(), nil, &hits); err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(hits))
	for _, h := range hits {
		ids = append(ids, h.ID)
	}
	return ids, nil
}
func (e *Engine) msSearch(ctx context.Context, owner, name string) ([]string, error) {
	body := map[string]any{"Name": name, "PageNumber": 1, "PageSize": 20, "SortBy": "Default", "Target": "Model"}
	if owner != "" {
		body["Owner"] = owner
	}
	var hits struct {
		Code int
		Data struct{ Models []struct{ Path, Name string } }
	}
	if err := e.request(ctx, "PUT", "https://modelscope.cn/api/v1/models", body, &hits); err != nil {
		return nil, err
	}
	if hits.Code != 200 {
		return nil, fmt.Errorf("ModelScope code %d", hits.Code)
	}
	var ids []string
	for _, h := range hits.Data.Models {
		ids = append(ids, h.Path+"/"+h.Name)
	}
	return ids, nil
}

// Ollama lists the variants of a model family at a single public path.
// Use the public library for discovery, then check registry manifests only.
var libraryTag = regexp.MustCompile(`href="/library/([a-z0-9][a-z0-9_.-]*):([a-z0-9][a-z0-9_.-]*)"`)
var modelScale = regexp.MustCompile(`^[0-9]+(\.[0-9]+)?[bm]$`)

func ollamaFamily(input string) string {
	name := strings.ToLower(input)
	if owner, repo, ok := strings.Cut(name, "/"); ok {
		// Don't silently substitute the original family for a user's fork.
		if !strings.HasPrefix(repo, owner) || !pathID.MatchString(input) {
			return ""
		}
		name = repo
	}
	if !modelName.MatchString(name) {
		return ""
	}
	return name
}

func (e *Engine) ollama(ctx context.Context, q Query) ([]Item, error) {
	family := ollamaFamily(q.Q)
	if family == "" {
		return nil, nil
	}
	base := "https://ollama.com/library/" + family
	var page string
	if err := e.read(ctx, base+"/tags", nil, &page); err != nil {
		if err == upstreamStatus(404) {
			return nil, nil
		}
		return nil, err
	}
	var items []Item
	seen := map[string]bool{}
	for _, match := range libraryTag.FindAllStringSubmatch(page, -1) {
		tag := match[2]
		if match[1] != family || !modelScale.MatchString(tag) || seen[tag] {
			continue
		}
		seen[tag] = true
		items = append(items, item(family+":"+tag, base+":"+tag, "model", "metadata"))
		if len(items) == 8 {
			break
		}
	}
	if len(items) == 0 && strings.Contains(page, `href="/library/`+family+`:latest"`) {
		items = append(items, item(family+":latest", base+":latest", "model", "metadata"))
	}
	if !q.Verify {
		return items, nil
	}
	var wg sync.WaitGroup
	slots := make(chan struct{}, 3)
	for i := range items {
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case slots <- struct{}{}:
				defer func() { <-slots }()
			case <-ctx.Done():
				return
			}
			_, tag, _ := strings.Cut(items[i].Title, ":")
			items[i].Check = e.ollamaManifest(ctx, family, tag)
		}()
	}
	wg.Wait()
	return items, nil
}

func (e *Engine) ollamaManifest(ctx context.Context, family, tag string) Check {
	c := Check{State: "metadata"}
	var manifest struct {
		Layers []struct {
			MediaType, From string
			Size            int64
		}
	}
	if e.read(ctx, "https://registry.ollama.ai/v2/library/"+family+"/manifests/"+tag, nil, &manifest) != nil {
		return c
	}
	for _, layer := range manifest.Layers {
		if layer.Size <= 0 || (layer.MediaType != "application/vnd.ollama.image.model" && layer.MediaType != "application/vnd.ollama.image.projector") {
			continue
		}
		if layer.MediaType == "application/vnd.ollama.image.model" {
			c.State = "manifest"
		}
		name := layer.From
		if name == "" {
			name = strings.TrimPrefix(layer.MediaType, "application/vnd.ollama.image.")
		}
		c.Files = append(c.Files, File{Name: name, Size: fmt.Sprint(layer.Size)})
	}
	return c
}
