package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
)

type Query struct {
	Async    bool     `json:"async,omitempty"`
	Q        string   `json:"q"`
	Kind     string   `json:"kind"`
	Channel  string   `json:"channel,omitempty"`
	Channels []string `json:"channels,omitempty"`
	Aliases  []string `json:"aliases,omitempty"`
	Verify   bool     `json:"verify"`
	// Explicitly opt in to the independent reference set for rechecking old links.
	IncludeKnown bool `json:"include_known,omitempty"`
}
type File struct {
	Name     string `json:"name"`
	Size     string `json:"size"`
	Modified string `json:"modified,omitempty"`
}
type Check struct {
	SizeBytes int64  `json:"size_bytes,omitempty"`
	State     string `json:"state"`
	Reason    string `json:"reason,omitempty"`
	Folder    string `json:"folder,omitempty"`
	Files     []File `json:"files,omitempty"`
}
type Item struct {
	AccessCode string   `json:"access_code,omitempty"`
	LocalOnly  bool     `json:"local_only,omitempty"`
	CheckedAt  int64    `json:"checked_at,omitempty"`
	ExpiresAt  int64    `json:"expires_at,omitempty"`
	URL        string   `json:"url"`
	Title      string   `json:"title"`
	Type       string   `json:"type"`
	Sources    []string `json:"sources"`
	Check
	SHA     string   `json:"reported_sha256,omitempty"`
	Mirrors []string `json:"possible_mirrors,omitempty"`
	score   int
}
type Stat struct {
	Name  string `json:"source"`
	Count int    `json:"count"`
	MS    int64  `json:"ms"`
	Error string `json:"error,omitempty"`
}
type Result struct {
	Cached       bool      `json:"cached,omitempty"`
	Pending      int       `json:"pending"`
	Query        Query     `json:"query"`
	At           time.Time `json:"at"`
	MS           int64     `json:"ms"`
	DiscoveryMS  int64     `json:"discovery_ms"`
	LiveURLs     int       `json:"live_urls"`
	LiveVerified int       `json:"live_verified_groups"`
	Raw          int       `json:"raw"`
	Unique       int       `json:"unique_urls"`
	Groups       int       `json:"groups"`
	Verified     int       `json:"verified_groups"`
	Stats        []Stat    `json:"sources"`
	Items        []Item    `json:"items"`
}
type fetcher func(context.Context, Query) ([]Item, error)
type Engine struct {
	releases sync.Map
	db       *store
	client   *http.Client
	pan      string
	known    []Item
	indexMu  sync.RWMutex
	catalogs catalogs
	browser  chan struct{}
	slots    chan struct{}
	python   string
}

func norm(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, s)
}
func (q Query) match(title string) bool {
	n := norm(title)
	for _, s := range append([]string{q.Q}, q.Aliases...) {
		if x := norm(s); x != "" && strings.Contains(n, x) {
			return true
		}
	}
	return false
}
func (q Query) exact(title string) bool {
	for _, s := range append([]string{q.Q}, q.Aliases...) {
		if norm(s) == norm(title) {
			return true
		}
	}
	return false
}
func (q Query) validate() error {
	if len(q.Q) > 240 || norm(q.Q) == "" || len(q.Aliases) > 5 {
		return errors.New("invalid query or aliases")
	}
	for _, s := range q.Aliases {
		if norm(s) == "" || len(s) > 240 {
			return errors.New("invalid alias")
		}
	}
	switch q.Kind {
	case "film", "book", "software", "paper", "model", "linux":
	default:
		return errors.New("kind: film/book/software/paper/model/linux")
	}
	if q.Channel != "" && len(q.Channels) > 0 {
		return errors.New("use either channel or channels")
	}
	seen := map[string]bool{}
	for _, name := range q.selectedChannels() {
		if name != "official" && !validPanType(name) || seen[name] {
			return errors.New("unknown or repeated channel")
		}
		seen[name] = true
	}
	if q.IncludeKnown && q.Kind != "film" {
		return errors.New("reference set only available for film")
	}
	return nil
}

// Keep the original API defaults for clients that omit both fields.
func (q Query) selectedChannels() []string {
	if len(q.Channels) != 0 {
		return q.Channels
	}
	if q.Channel != "" {
		return []string{q.Channel}
	}
	if q.Kind == "film" {
		return []string{"official", "quark"}
	}
	return []string{"official"}
}

func (q Query) panTypes() []string {
	var types []string
	for _, c := range q.selectedChannels() {
		if c != "official" {
			types = append(types, c)
		}
	}
	return types
}

func (e *Engine) providers(q Query) map[string]fetcher {
	p := map[string]fetcher{}
	if slices.Contains(q.selectedChannels(), "official") {
		switch q.Kind {
		case "film":
			p["wikidata"] = e.wikiData
		case "book":
			p["openlibrary"] = e.library
			p["wikisource"] = e.wikiSource
			p["d2l"] = e.d2l
		case "paper":
			p["openalex"] = e.openalex
			p["crossref"] = e.crossref
		case "software", "linux":
			if systemFamily(q.Q) != "" {
				p["systems"] = e.systemSearch
				break
			}
			p["homebrew"] = e.brew
			p["github"] = e.github
		case "model":
			p["huggingface"] = e.hf
			p["modelscope"] = e.ms
			if ollamaFamily(q.Q) != "" {
				p["ollama"] = e.ollama
			}
		}
	}
	types := q.panTypes()
	if e.db != nil && !q.IncludeKnown && (len(types) > 0 || q.Kind == "model" || q.Kind == "software" || q.Kind == "paper") {
		p["local"] = e.db.local
	}
	for name, records := range e.currentCatalogs()[q.Kind] {
		if (strings.HasPrefix(name, "public:") && slices.Contains(q.selectedChannels(), "official") && !(q.Kind == "software" && systemFamily(q.Q) != "")) || (strings.HasPrefix(name, "index:") && len(types) > 0) {
			p[name] = catalogSearch(records)
		}
	}
	if len(types) > 0 && e.pan != "" {
		p["pan:tg"] = e.pansou("tg")
		p["pan:plugin"] = e.pansou("plugin")
	}
	if slices.Contains(types, "quark") {
		p["web:dizhu"] = e.posts
		if q.IncludeKnown {
			p["reference"] = func(_ context.Context, q Query) (out []Item, err error) {
				for _, v := range e.known {
					if q.exact(v.Title) {
						out = append(out, v)
					}
				}
				return
			}
		}
	}
	return p
}
func merge(in []Item) []Item {
	seen := map[string]int{}
	out := make([]Item, 0, len(in))
	for _, v := range in {
		if v.URL == "" {
			continue
		}
		key, code := driveIdentity(v)
		if i, ok := seen[key]; ok {
			if out[i].LocalOnly && !v.LocalOnly {
				out[i].Title = v.Title
				out[i].LocalOnly = false
			}
			if out[i].AccessCode == "" {
				out[i].AccessCode = v.AccessCode
			}
			if code {
				if _, has := driveIdentity(out[i]); !has {
					out[i].URL = v.URL
				}
			}
			out[i].Sources = append(out[i].Sources, v.Sources...)
		} else {
			seen[key] = len(out)
			out = append(out, v)
		}
	}
	for i := range out {
		sort.Strings(out[i].Sources)
		s := out[i].Sources[:0]
		for _, v := range out[i].Sources {
			if len(s) == 0 || s[len(s)-1] != v {
				s = append(s, v)
			}
		}
		out[i].Sources = s
	}
	return out
}

func (e *Engine) search(ctx context.Context, q Query, providers map[string]fetcher) Result {
	return e.run(ctx, q, providers, func(string, any) {})
}
func (e *Engine) run(ctx context.Context, q Query, providers map[string]fetcher, emit emitEvent) Result {
	start := time.Now()
	r := Result{Query: q, At: start.UTC()}
	persist := e.db != nil && !q.IncludeKnown
	if persist {
		if cached, err := e.db.snapshot(q, false); err == nil {
			return e.cachedResult(ctx, cached, start, emit)
		} else if err != sql.ErrNoRows {
			log.Print("read snapshot: ", err)
		}
	}
	type batch struct {
		stat Stat
		list []Item
	}
	results := make(chan batch, len(providers))
	for name, fn := range providers {
		go func() {
			t := time.Now()
			d := 15 * time.Second
			if name == "pan:plugin" {
				d = 36 * time.Second
			}
			c, cancel := context.WithTimeout(ctx, d)
			defer cancel()
			lookup := q
			if persist && q.Kind == "model" && (name == "ollama" || name == "huggingface" || name == "modelscope") {
				lookup.Verify = false
			}
			rows, err := fn(c, lookup)
			s := Stat{Name: name, MS: time.Since(t).Milliseconds(), Count: len(rows)}
			if err != nil {
				s.Error = err.Error()
			}
			for i := range rows {
				rows[i].Sources = append(rows[i].Sources, name)
			}
			results <- batch{s, rows}
		}()
	}
	var all []Item
	var preview <-chan time.Time
	var scores map[string]quality
	staged := false
	seen := map[string]bool{}
	if persist && q.Verify && q.Async {
		scores = e.db.scores()
		tick := time.NewTicker(300 * time.Millisecond)
		defer tick.Stop()
		preview = tick.C
	}
	for remaining := len(providers); remaining > 0; {
		var b batch
		select {
		case b = <-results:
			remaining--
		case <-preview:
			if len(all) > 0 {
				e.db.preview(q, all, seen, emit)
			}
			continue
		}
		if preview != nil && len(b.list) > 0 && ctx.Err() == nil {
			pan := strings.HasPrefix(b.stat.Name, "pan:")
			if (pan && !staged) || b.stat.Name == "local" || !browserDrive(b.list[0].Type) {
				if err := e.db.stage(q, b.list, scores); err != nil {
					log.Print("first checks: ", err)
				}
				if pan {
					staged = true
				}
			}
		}
		r.Stats = append(r.Stats, b.stat)
		all = append(all, b.list...)
		if persist && q.Verify && b.stat.Name == "local" {
			preview := Result{Query: q, Items: slices.Clone(b.list)}
			if err := e.db.apply(&preview); err == nil {
				b.list = preview.Items
			}
		}
		emit("source", struct {
			Stat  Stat   `json:"stat"`
			Items []Item `json:"items"`
		}{b.stat, b.list})
	}
	sort.Slice(r.Stats, func(i, j int) bool { return r.Stats[i].Name < r.Stats[j].Name })
	// Verify live discoveries before optional reference-only URLs.
	sort.Slice(all, func(i, j int) bool {
		if all[i].URL != all[j].URL {
			return all[i].URL < all[j].URL
		}
		return all[i].Title < all[j].Title
	})
	r.Raw = len(all)
	r.Items = merge(all)
	sort.SliceStable(r.Items, func(i, j int) bool {

		return !referenceOnly(r.Items[i]) && referenceOnly(r.Items[j])
	})
	r.Unique = len(r.Items)
	r.DiscoveryMS = time.Since(start).Milliseconds()
	if persist && ctx.Err() == nil {
		if err := e.db.save(r); err == nil {
			return e.cachedResult(ctx, r, start, emit)
		} else {
			log.Print("save snapshot: ", err)
		}
	}
	if q.Verify {
		e.verify(ctx, q, r.Items, emit)
	}
	rank(&r)
	r.MS = time.Since(start).Milliseconds()
	return r
}

func referenceOnly(v Item) bool { return len(v.Sources) == 1 && v.Sources[0] == "reference" }

func fingerprint(kind string, v Item) string {
	if v.SHA != "" {
		return "sha256:" + v.SHA
	}
	if v.State != "file_match" {
		return ""
	}
	// Multiple files might be episodes or collections. Don't group by just the first.
	key := ""
	for _, f := range v.Files {
		if !validExt(kind, f.Name) {
			continue
		}
		if key != "" || f.Size == "" || f.Modified == "" {
			return ""
		}
		key = fmt.Sprintf("weak:%s|%s|%s", strings.ToLower(f.Name), f.Size, f.Modified)
	}
	return key
}

func rank(r *Result) {
	groups := map[string]int{}
	scores := map[string]int{"file_match": 9, "bytes": 9, "readable": 9, "manifest": 8, "listed": 5, "share_open": 5, "metadata": 4, "unchecked": 3, "link": 3, "unknown": 2, "locked": 1}
	for i := range r.Items {
		v := &r.Items[i]
		v.score = scores[v.State]
	}
	sort.SliceStable(r.Items, func(i, j int) bool { return r.Items[i].score > r.Items[j].score })
	for i := range r.Items {
		v := &r.Items[i]
		if !v.LocalOnly && !referenceOnly(*v) {
			r.LiveURLs++
		}
		if k := fingerprint(r.Query.Kind, *v); k != "" {
			if j, ok := groups[k]; ok {
				a := &r.Items[j]
				a.Mirrors = append(a.Mirrors, v.URL)
				v.Mirrors = []string{a.URL}
				if v.score >= 8 {
					v.score = 6
				}
				continue
			}
			groups[k] = i
		}
		r.Groups++
		if v.score >= 8 {
			r.Verified++
			if !v.LocalOnly && !referenceOnly(*v) {
				r.LiveVerified++
			}
		}
	}
	sort.SliceStable(r.Items, func(i, j int) bool { return r.Items[i].score > r.Items[j].score })
}
func (e *Engine) routes() http.Handler {
	mux := http.NewServeMux()
	serveUI(mux)

	mux.HandleFunc("GET /discover", e.home)
	mux.HandleFunc("DELETE /discover", e.home)
	mux.HandleFunc("GET /quality", func(w http.ResponseWriter, r *http.Request) {
		if e.db == nil {
			respond(w, map[string]quality{})
			return
		}
		respond(w, e.db.scores())
	})
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		var queue map[string]int
		indexes := e.currentCatalogs()
		channels := indexes.channels()
		if e.db != nil {
			queue, _ = e.db.counts()
			if e.pan == "" {
				if err := e.db.addLocalChannels(channels); err != nil {
					log.Print(err)
				}
			}
		}
		respond(w, map[string]any{"ok": true, "database": queue, "pansou_configured": e.pan != "", "catalog_channels": channels, "indexes": indexes.counts(), "reference_count": len(e.known)})
	})
	searchHandler := func(w http.ResponseWriter, r *http.Request) {
		// Browser-facing loopback service: accept JSON only. No CORS.
		if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			http.Error(w, "expected application/json", 415)
			return
		}
		var q Query
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		dec.DisallowUnknownFields()
		if dec.Decode(&q) != nil || dec.Decode(&struct{}{}) != io.EOF {
			http.Error(w, "invalid JSON", 400)
			return
		}
		q.Q = strings.TrimSpace(q.Q)
		if err := q.validate(); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		if r.URL.Path == "/search/status" {
			if e.db == nil || q.IncludeKnown {
				http.Error(w, "not cached", 404)
				return
			}
			snap, err := e.db.snapshot(q, true)
			if err != nil {
				http.Error(w, "not cached", 404)
				return
			}
			if q.Verify {
				if err = e.db.apply(&snap); err != nil {
					http.Error(w, "database unavailable", 503)
					return
				}
			}
			rank(&snap)
			respond(w, snap)
			return
		}
		providers := e.providers(q)
		if len(providers) == 0 {
			http.Error(w, "no configured source for selected channels", http.StatusServiceUnavailable)
			return
		}
		select {
		case e.slots <- struct{}{}:
			defer func() { <-e.slots }()
		default:
			http.Error(w, "busy", 429)
			return
		}
		if e.db != nil && r.Header.Get("X-SourceScout") == "web" {
			if err := e.db.recordSearch(q); err != nil {
				log.Print("popularity: ", err)
			}
		}
		ctx, cancel := context.WithTimeout(r.Context(), 140*time.Second)
		defer cancel()
		if r.URL.Path == "/search/stream" {
			e.stream(ctx, w, q, providers)
			return
		}
		respond(w, e.search(ctx, q, providers))
	}
	mux.HandleFunc("POST /search/status", searchHandler)
	mux.HandleFunc("POST /search", searchHandler)
	mux.HandleFunc("POST /search/stream", searchHandler)
	return mux
}
func respond(w http.ResponseWriter, v any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}
