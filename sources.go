package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
)

const quark = "https://pan.quark.cn/s/"

var share = regexp.MustCompile(`^https?://pan\.quark\.cn/s/([a-zA-Z0-9_-]{6,64})(?:[?#/].*)?$`)
var post = regexp.MustCompile(`([^<>\n]{1,150})[：:]\s*https://pan\.quark\.cn/s/([a-zA-Z0-9_-]{6,64})`)
var pathID = regexp.MustCompile(`^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$`)

func item(t, u, k, state string) Item {
	return Item{URL: u, Title: t, Type: k, Check: Check{State: state}}
}

type upstreamStatus int

func (s upstreamStatus) Error() string { return fmt.Sprintf("HTTP %d", s) }

func (e *Engine) read(ctx context.Context, u string, body any, out any) error {
	method := "GET"
	if body != nil {
		method = "POST"
	}
	return e.request(ctx, method, u, body, out)
}
func (e *Engine) request(ctx context.Context, method, u string, body, out any) error {
	var b []byte
	if body != nil {
		b, _ = json.Marshal(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "SourceScout/0.1 (local integration test)")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := e.client.Do(req)
	if method == "GET" && ctx.Err() == nil && (err != nil || res.StatusCode == 502 || res.StatusCode == 503 || res.StatusCode == 504) {
		if res != nil {
			res.Body.Close()
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(350 * time.Millisecond):
		}
		res, err = e.client.Do(req.Clone(ctx))
	}
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return upstreamStatus(res.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return err
	}
	if target, ok := out.(*string); ok {
		*target = string(raw)
		return nil
	}
	return json.Unmarshal(raw, out)
}
func (e *Engine) pansou(src string) fetcher {
	return func(ctx context.Context, q Query) ([]Item, error) {
		types := q.panTypes()
		if q.Kind == "model" && pathID.MatchString(q.Q) {
			_, name, _ := strings.Cut(q.Q, "/")
			q.Q = name
		}
		body := map[string]any{"kw": q.Q, "src": src, "cloud_types": types, "res": "merge", "conc": 4}
		if src == "tg" && q.Kind == "book" {
			body["channels"] = []string{"BooksRealm", "douerpan", "xuexiziliaobaibaoku", "ideahub_ml", "txtyzy", "quarkfree", "tgsearchers7", "kkwpzy", "quark_res", "yunpanx"}
		}
		if src == "tg" && q.Kind == "software" {
			body["channels"] = []string{"ruanjianfenxiang77", "tgsearchers7", "wangpan_HD", "kkwpzy", "quarkfree", "quark_res", "yunpanx", "Q66Share", "gotopan"}
		}
		type entry struct{ URL, Note, Source, Password string }
		type payload struct {
			Merged map[string][]entry `json:"merged_by_type"`
		}
		for n := 0; n < 2; n++ {
			var r struct {
				Code int
				Data payload
				payload
			}
			if err := e.read(ctx, e.pan+"/api/search", body, &r); err != nil {
				return nil, err
			}
			if r.Code != 0 {
				return nil, fmt.Errorf("PanSou code %d", r.Code)
			}
			var out []Item
			// Filter locally too. Older PanSou instances can return unrequested types.
			for _, typ := range types {
				rows := r.Data.Merged[typ]
				if rows == nil {
					rows = r.Merged[typ]
				}
				count := 0
				for _, v := range rows {
					link := panLink(typ, v.URL, v.Password)
					if link == "" {
						continue
					}
					title := driveTitle(q, v.Note)
					if title == "" {
						continue
					}
					it := driveItem(title, link, typ)
					if v.Source != "" {
						it.Sources = []string{v.Source}
					}
					out = append(out, it)
					count++
					if count >= 160 {
						break
					}
				}
			}
			if len(out) > 0 || n == 1 || !q.Verify {
				return out, nil
			}
			// A cold asynchronous cache may still be empty on the first reply.
			delay := 10 * time.Second
			if src == "tg" {
				delay = 2 * time.Second
			}
			select {
			case <-time.After(delay):
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		return nil, nil
	}
}
func (e *Engine) posts(ctx context.Context, q Query) ([]Item, error) {
	var raw string
	if err := e.read(ctx, "https://dizhupan.com/?s="+url.QueryEscape(q.Q), nil, &raw); err != nil {
		return nil, err
	}
	var rows []Item
	for _, m := range post.FindAllStringSubmatch(html.UnescapeString(raw), 100) {
		if q.match(m[1]) {
			rows = append(rows, item(strings.TrimSpace(m[1]), quark+m[2], "quark", "unchecked"))
		}
	}
	return rows, nil
}
func (e *Engine) wikiData(ctx context.Context, q Query) ([]Item, error) {
	var rows []Item
	for _, s := range append([]string{q.Q}, q.Aliases...) {
		lang := "zh"
		if len(s) == len([]rune(s)) {
			lang = "en"
		}
		var r struct{ Search []struct{ Label, ID string } }
		if err := e.read(ctx, "https://www.wikidata.org/w/api.php?action=wbsearchentities&language="+lang+"&format=json&search="+url.QueryEscape(s), nil, &r); err != nil {
			return rows, err
		}
		for _, x := range r.Search {
			if q.match(x.Label) {
				rows = append(rows, item(x.Label, "https://www.wikidata.org/wiki/"+x.ID, "catalog", "metadata"))
			}
		}
		if len(rows) > 0 {
			break
		}
	}
	return rows, nil
}
func (e *Engine) library(ctx context.Context, q Query) ([]Item, error) {
	var r struct{ Docs []struct{ Title, Key string } }
	if err := e.read(ctx, "https://openlibrary.org/search.json?title="+url.QueryEscape(q.Q)+"&limit=5&fields=key,title", nil, &r); err != nil {
		return nil, err
	}
	var out []Item
	for _, d := range r.Docs {
		if q.exact(d.Title) && strings.HasPrefix(d.Key, "/works/") {
			out = append(out, item(d.Title, "https://openlibrary.org"+d.Key, "catalog", "metadata"))
		}
	}
	return out, nil
}
func (e *Engine) wikiSource(ctx context.Context, q Query) ([]Item, error) {
	var r struct {
		Query struct {
			Search []struct {
				Title  string
				PageID int
			}
		}
	}
	if err := e.read(ctx, "https://zh.wikisource.org/w/api.php?action=query&list=search&srsearch="+url.QueryEscape(q.Q)+"&format=json&srlimit=3", nil, &r); err != nil {
		return nil, err
	}
	var out []Item
	for _, d := range r.Query.Search {
		if q.exact(d.Title) {
			out = append(out, item(d.Title, fmt.Sprintf("https://zh.wikisource.org/?curid=%d", d.PageID), "reading", "unchecked"))
		}
	}
	return out, nil
}

var pdf = regexp.MustCompile(`href=["'](?:\./|/)?(pdf/[\w.-]+\.pdf)["']`)

func (e *Engine) d2l(ctx context.Context, q Query) ([]Item, error) {
	const title = "动手学深度学习"
	const base = "https://zh.d2l.ai/"
	if !q.match(title) {
		return nil, nil
	}
	var raw string
	if err := e.read(ctx, base, nil, &raw); err != nil {
		return nil, err
	}
	if !strings.Contains(raw, title) {
		return nil, errors.New("unrecognized publisher page")
	}
	var out []Item
	for _, m := range pdf.FindAllStringSubmatch(raw, 12) {
		out = append(out, item(title+" "+m[1], base+m[1], "pdf", "unchecked"))
	}
	return out, nil
}
func (e *Engine) openalex(ctx context.Context, q Query) ([]Item, error) {
	var r struct {
		Results []struct{ Title, DOI, ID string }
	}
	if err := e.read(ctx, "https://api.openalex.org/works?search="+url.QueryEscape(q.Q)+"&per_page=3", nil, &r); err != nil {
		return nil, err
	}
	var out []Item
	for _, v := range r.Results {
		if norm(q.Q) == norm(v.Title) {
			u := v.ID
			if strings.HasPrefix(v.DOI, "https://doi.org/") {
				u = strings.ToLower(v.DOI)
			}
			if strings.HasPrefix(u, "https://doi.org/") || strings.HasPrefix(u, "https://openalex.org/") {
				out = append(out, item(v.Title, u, "catalog", "metadata"))
				if m := arxivDOI.FindStringSubmatch(u); m != nil {
					out = append(out, item(v.Title, "https://arxiv.org/pdf/"+m[1], "pdf", "unchecked"))
				}
			}
		}
	}
	return out, nil
}
func (e *Engine) crossref(ctx context.Context, q Query) ([]Item, error) {
	var r struct {
		Message struct {
			Items []struct {
				Title []string
				DOI   string
			}
		}
	}
	if err := e.read(ctx, "https://api.crossref.org/works?query.title="+url.QueryEscape(q.Q)+"&rows=4", nil, &r); err != nil {
		return nil, err
	}
	var out []Item
	for _, v := range r.Message.Items {
		if len(v.Title) > 0 && norm(q.Q) == norm(v.Title[0]) && v.DOI != "" {
			out = append(out, item(v.Title[0], "https://doi.org/"+strings.ToLower(v.DOI), "catalog", "metadata"))
		}
	}
	return out, nil
}
func (e *Engine) hfExact(ctx context.Context, q Query) ([]Item, error) {
	if !pathID.MatchString(q.Q) {
		return nil, errors.New("expected org/model")
	}
	var r struct {
		ID       string
		Siblings []struct {
			Rfilename string
			Size      int64
		}
	}
	endpoint := "https://huggingface.co/api/models/" + q.Q
	if q.Verify {
		endpoint += "?blobs=true"
	}
	if err := e.read(ctx, endpoint, nil, &r); err != nil {
		return nil, err
	}
	if !strings.EqualFold(r.ID, q.Q) {
		return nil, errors.New("model mismatch")
	}
	it := item(r.ID, "https://huggingface.co/"+r.ID, "model", "metadata")
	for _, f := range r.Siblings {
		if strings.HasSuffix(f.Rfilename, ".safetensors") || strings.HasSuffix(f.Rfilename, ".gguf") {
			it.State = "manifest"
			it.Files = append(it.Files, File{Name: f.Rfilename, Size: fmt.Sprint(f.Size)})
		}
	}
	return []Item{it}, nil
}
func (e *Engine) msExact(ctx context.Context, q Query) ([]Item, error) {
	if !pathID.MatchString(q.Q) {
		return nil, errors.New("expected org/model")
	}
	var r struct{ Data struct{ Path, Name string } }
	if err := e.read(ctx, "https://modelscope.cn/api/v1/models/"+q.Q, nil, &r); err != nil {
		return nil, err
	}
	if !strings.EqualFold(r.Data.Path+"/"+r.Data.Name, q.Q) {
		return nil, errors.New("model mismatch")
	}
	it := item(q.Q, "https://modelscope.cn/models/"+q.Q, "model", "metadata")
	if q.Verify {
		var files struct {
			Data struct {
				Files []struct {
					Name string
					Size int64
				}
			}
		}
		if err := e.read(ctx, "https://modelscope.cn/api/v1/models/"+q.Q+"/repo/files?Revision=master&Recursive=true", nil, &files); err != nil {
			return []Item{it}, err
		}
		for _, f := range files.Data.Files {
			if validExt("model", f.Name) && f.Size > 0 {
				it.State = "manifest"
				it.Files = append(it.Files, File{Name: f.Name, Size: fmt.Sprint(f.Size)})
			}
		}
	}
	return []Item{it}, nil
}
func (e *Engine) github(ctx context.Context, q Query) ([]Item, error) {
	repo := q.Q
	if !pathID.MatchString(repo) {
		var r struct {
			Items []struct {
				Full string `json:"full_name"`
			}
		}
		if err := e.read(ctx, "https://api.github.com/search/repositories?q="+url.QueryEscape(q.Q+" in:name")+"&per_page=3", nil, &r); err != nil {
			return nil, err
		}
		for _, v := range r.Items {
			if pathID.MatchString(v.Full) && q.match(strings.SplitN(v.Full, "/", 2)[1]) {
				repo = v.Full
				break
			}
		}
		if !pathID.MatchString(repo) {
			return nil, nil
		}
	}
	var r struct {
		Assets []struct {
			Name, Digest string
			Size         int64
			URL          string `json:"browser_download_url"`
		}
	}
	if err := e.read(ctx, "https://api.github.com/repos/"+repo+"/releases/latest", nil, &r); err != nil {
		return nil, err
	}
	var out []Item
	for _, v := range r.Assets {
		if validExt("software", v.Name) && strings.HasPrefix(v.URL, "https://github.com/"+repo+"/releases/download/") {
			it := item(repo+" "+v.Name, v.URL, "installer", "unchecked")
			it.SizeBytes = v.Size
			if strings.HasPrefix(v.Digest, "sha256:") {
				it.SHA = cleanSHA(strings.TrimPrefix(v.Digest, "sha256:"))
			}
			out = append(out, it)
			if len(out) >= 6 {
				break
			}
		}
	}
	return out, nil
}
func (e *Engine) brew(ctx context.Context, q Query) ([]Item, error) {
	token := q.Q
	if strings.Contains(token, "/") {
		if len(q.Aliases) == 0 {
			return nil, nil
		}
		token = q.Aliases[0]
	}
	if !regexp.MustCompile(`^[a-zA-Z0-9-]+$`).MatchString(token) {
		return nil, nil
	}
	var r struct{ URL, Token, Version, SHA256 string }
	if err := e.read(ctx, "https://formulae.brew.sh/api/cask/"+strings.ToLower(token)+".json", nil, &r); err != nil {
		return nil, err
	}
	if !strings.EqualFold(r.Token, token) || !strings.HasPrefix(r.URL, "https://") {
		return nil, nil
	}
	it := item(r.Token+" "+r.Version, r.URL, "installer", "unchecked")
	it.SHA = cleanSHA(r.SHA256)
	return []Item{it}, nil
}

var arxivDOI = regexp.MustCompile(`^https://doi[.]org/10[.]48550/arxiv[.]([0-9]{4}[.][0-9]{4,5})$`)
var version = regexp.MustCompile(`\b[0-9]{2}\.[0-9]{2}\b`)
var torrent = regexp.MustCompile(`href="(ubuntu-[0-9.]+-(?:desktop|live-server)-amd64\.iso\.torrent)"`)

func (e *Engine) ubuntu(ctx context.Context, q Query) ([]Item, error) {
	ver := version.FindString(q.Q)
	if ver == "" || !strings.Contains(strings.ToLower(q.Q), "ubuntu") {
		return nil, errors.New("expected Ubuntu YY.MM")
	}
	base := "https://releases.ubuntu.com/" + ver + "/"
	var raw string
	if err := e.read(ctx, base, nil, &raw); err != nil {
		return nil, err
	}
	var out []Item
	for _, m := range torrent.FindAllStringSubmatch(raw, 20) {
		if strings.Contains(strings.ToLower(q.Q), "desktop") && !strings.Contains(m[1], "desktop") {
			continue
		}
		if strings.Contains(strings.ToLower(q.Q), "server") && !strings.Contains(m[1], "server") {
			continue
		}
		out = append(out, item(m[1], base+m[1], "torrent", "unchecked"))
	}
	slices.Reverse(out)
	return out, nil
}

var shaPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

func cleanSHA(s string) string {
	s = strings.ToLower(s)
	if shaPattern.MatchString(s) {
		return s
	}
	return ""
}
