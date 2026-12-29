package main

import (
	"context"
	"log"
	"strings"
	"sync"
	"time"
)

func (e *Engine) runWorker(ctx context.Context, lane int) {
	if lane == browserLane {
		e.serveBrowser(ctx)
		return
	}
	s := e.db
	for ctx.Err() == nil {
		batch, err := s.take(lane, 16)
		if err != nil {
			log.Print("verification queue: ", err)
		}
		if len(batch) == 0 {
			select {
			case <-ctx.Done():
				return
			case <-time.After(15 * time.Second):
			case <-s.wake[lane]:
			}
			continue
		}
		limit, cancel := context.WithTimeout(ctx, 145*time.Second)
		e.processHTTP(limit, batch)
		cancel()
	}
}

func (e *Engine) processHTTP(ctx context.Context, batch []task) {
	save := func(i int, c Check) {
		if err := e.db.finish(batch[i], c); err != nil {
			log.Print("save check: ", err)
		}
	}
	var wg sync.WaitGroup
	slots := make(chan struct{}, 5)
	for i, j := range batch {
		slots <- struct{}{}
		wg.Go(func() {
			defer func() { <-slots }()
			if j.v.Type == "model" {
				save(i, e.checkModel(ctx, j.v))
			} else {
				e.probe(ctx, &j.v)
				save(i, j.v.Check)
			}
		})
	}
	wg.Wait()
}

func (e *Engine) checkModel(ctx context.Context, v Item) Check {
	q := Query{Kind: "model", Q: v.Title, Verify: true}
	var rows []Item
	switch {
	case v.URL == "https://huggingface.co/"+v.Title:
		rows, _ = e.hfExact(ctx, q)
	case v.URL == "https://modelscope.cn/models/"+v.Title:
		rows, _ = e.msExact(ctx, q)
	case v.URL == "https://ollama.com/library/"+v.Title:
		family, tag, ok := strings.Cut(v.Title, ":")
		if ok && family != "" && ollamaFamily(family) == family && (tag == "latest" || modelScale.MatchString(tag)) {
			return e.ollamaManifest(ctx, family, tag)
		}
	}
	if len(rows) > 0 {
		return rows[0].Check
	}
	return Check{State: "unknown", Reason: "manifest unavailable"}
}
