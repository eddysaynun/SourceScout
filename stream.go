package main

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"sort"
	"strings"
)

//go:embed web
var frontend embed.FS

func serveUI(mux *http.ServeMux) {
	root, err := fs.Sub(frontend, "web")
	if err != nil {
		panic(err)
	}
	files := http.FileServer(http.FS(root))
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-cache")
		files.ServeHTTP(w, r)
	})
}

type emitEvent func(string, any)

func (e *Engine) stream(ctx context.Context, w http.ResponseWriter, q Query, providers map[string]fetcher) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	flush := http.NewResponseController(w)
	send := func(event string, data any) {
		if ctx.Err() != nil {
			return
		}
		b, err := json.Marshal(data)
		if err != nil {
			cancel()
			return
		}
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b); err != nil || flush.Flush() != nil {
			cancel()
		}
	}
	names := make([]string, 0, len(providers))
	for name := range providers {
		names = append(names, name)
	}
	sort.Strings(names)
	send("start", names)
	r := e.run(ctx, q, providers, send)
	send("done", r)
}

// The request goroutine alone writes to the stream and mutates the result.
// Probe workers operate on copies, so a slow client cannot race a detector.
func (e *Engine) verify(ctx context.Context, q Query, items []Item, emit emitEvent) {
	var ids []string
	indices := map[string]int{}
	type update struct {
		index int
		check Check
	}
	completed := make(chan update, len(items))
	count := 0
	for i, v := range items {
		if v.Type == "quark" {
			if len(ids) == 16 {
				items[i].Reason = "limit"
				emit("checked", items[i])
				continue
			}
			id := strings.TrimPrefix(v.URL, quark)
			ids = append(ids, id)
			indices[id] = i
		} else if v.State == "unchecked" {
			go func() { e.probe(ctx, &v); completed <- update{i, v.Check} }()
		} else {
			continue
		}
		count++
	}
	if len(ids) > 0 {
		go func() {
			err := e.list(ctx, ids, func(id string, c Check) {
				if i, ok := indices[id]; ok {
					completed <- update{i, classify(q, c)}
					delete(indices, id)
				}
			})
			for _, i := range indices {
				reason := "browser unavailable"
				if err != nil {
					reason = err.Error()
				}
				completed <- update{i, Check{State: "unknown", Reason: reason}}
			}
		}()
	}
	for range count {
		select {
		case u := <-completed:
			items[u.index].Check = u.check
			emit("checked", items[u.index])
		case <-ctx.Done():
			return
		}
	}
}
