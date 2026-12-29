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

// Take one result per distinct index, plugin or channel before taking
// another from the same origin. Keep history-only samples at the end.
func diversify(queue []driveJob, items []Item) []driveJob {
	counts := map[string]int{}
	order := map[int]int{}
	for _, job := range queue {
		v := items[job.ID]
		origin := ""
		for _, src := range v.Sources {
			if !strings.HasPrefix(src, "pan:") {
				origin = src
				break
			}
		}
		order[job.ID] = counts[origin]
		counts[origin]++
	}
	sort.SliceStable(queue, func(i, j int) bool {
		a, b := items[queue[i].ID], items[queue[j].ID]
		if referenceOnly(a) != referenceOnly(b) {
			return !referenceOnly(a)
		}
		ai, bi := order[queue[i].ID], order[queue[j].ID]
		if ai != bi {
			return ai < bi
		}
		return len(a.Sources) > len(b.Sources)
	})
	return queue
}

// Round-robin over drives so a large batch from one site cannot consume
// the entire verification budget. ID is the index in the deduplicated slice.
func driveJobs(items []Item) []driveJob {
	var types []string
	queues := map[string][]driveJob{}
	for i, v := range items {
		if !browserDrive(v.Type) || v.State != "unchecked" {
			continue
		}
		target := checkURL(v.Type, v.URL)
		if target == "" {
			items[i].Check = Check{State: "unknown", Reason: "unsupported share URL"}
			continue
		}
		if queues[v.Type] == nil {
			types = append(types, v.Type)
		}
		queues[v.Type] = append(queues[v.Type], driveJob{i, v.Type, target})
	}
	for typ, queue := range queues {
		queues[typ] = diversify(queue, items)
	}
	var jobs []driveJob
	for round := 0; round < 16; round++ {
		for _, typ := range types {
			if round < len(queues[typ]) && len(jobs) < 32 {
				jobs = append(jobs, queues[typ][round])
			}
		}
	}
	return jobs
}

// Probe workers operate on copies, so a slow client cannot race a detector.
func (e *Engine) verify(ctx context.Context, q Query, items []Item, emit emitEvent) {
	jobs := driveJobs(items)
	pending := map[int]bool{}
	for _, job := range jobs {
		pending[job.ID] = true
	}
	type update struct {
		index int
		check Check
	}
	completed := make(chan update, len(items))
	count := len(jobs)
	for i, v := range items {
		if browserDrive(v.Type) {
			if !pending[i] {
				if v.State == "unchecked" {
					items[i].Reason = "limit"
				}
				emit("checked", items[i])
			}
		} else if v.State == "unchecked" {
			count++
			go func() { e.probe(ctx, &v); completed <- update{i, v.Check} }()
		}
	}
	if len(jobs) > 0 {
		go func() {
			err := e.list(ctx, jobs, func(i int, c Check) {
				if pending[i] {
					completed <- update{i, classify(q, c)}
					delete(pending, i)
				}
			})
			for i := range pending {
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
