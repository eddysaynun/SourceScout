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
