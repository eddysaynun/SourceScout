package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestStreamFlushesBeforeSlowSourceAndProbe(t *testing.T) {
	allowSource := make(chan struct{})
	allowCheck := make(chan struct{})
	wait := func(ctx context.Context, ch chan struct{}) error {
		select {
		case <-ch:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	e := Engine{client: &http.Client{Transport: rt(func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "slow.pdf") {
			if err := wait(r.Context(), allowCheck); err != nil {
				return nil, err
			}
		}
		return &http.Response{StatusCode: 206, Header: http.Header{"Content-Range": {"bytes 0-7/12345"}}, ContentLength: 8, Body: io.NopCloser(strings.NewReader("%PDF-1.4"))}, nil
	})}}
	providers := map[string]fetcher{
		"fast": func(ctx context.Context, q Query) ([]Item, error) {
			return []Item{item("fast", "https://arxiv.org/fast.pdf", "pdf", "unchecked")}, nil
		},
		"slow": func(ctx context.Context, q Query) ([]Item, error) {
			if err := wait(ctx, allowSource); err != nil {
				return nil, err
			}
			return []Item{item("slow", "https://arxiv.org/slow.pdf", "pdf", "unchecked")}, nil
		},
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e.stream(r.Context(), w, Query{Q: "test", Kind: "paper", Verify: true}, providers)
	}))
	defer srv.Close()
	client := srv.Client()
	client.Timeout = 4 * time.Second
	res, err := client.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	rd := bufio.NewScanner(res.Body)
	next := func(event string) string {
		t.Helper()
		if !rd.Scan() || rd.Text() != "event: "+event || !rd.Scan() {
			t.Fatalf("expected %s, got %q (%v)", event, rd.Text(), rd.Err())
		}
		line := strings.TrimPrefix(rd.Text(), "data: ")
		if !rd.Scan() || rd.Text() != "" {
			t.Fatal("missing event boundary")
		}
		return line
	}
	next("start")
	if !strings.Contains(next("source"), "fast.pdf") {
		t.Fatal("fast source missing")
	}
	close(allowSource)
	next("source")
	var first Item
	if err := json.Unmarshal([]byte(next("checked")), &first); err != nil || first.Title != "fast" || first.SizeBytes != 12345 || first.State != "bytes" {
		t.Fatal(err, first)
	}
	close(allowCheck)
	next("checked")
	var done Result
	if err := json.Unmarshal([]byte(next("done")), &done); err != nil || done.Verified != 2 {
		t.Fatal(err, done)
	}
}
func TestWebAndStreamRoutes(t *testing.T) {
	e := Engine{slots: make(chan struct{}, 1)}
	h := e.routes()
	for _, url := range []string{"/", "/style.css", "/app.js", "/shelf.svg", "/logo.svg"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", url, nil))
		if w.Code != 200 || w.Body.Len() == 0 {
			t.Fatal(url, w.Code)
		}
	}
	for _, path := range []string{"/search", "/search/stream"} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", path, strings.NewReader(`{"q":"bad!","kind":"model"}`))
		r.Header.Set("Content-Type", "application/json")
		h.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatal(w.Code)
		}
		if path == "/search" && !json.Valid(w.Body.Bytes()) {
			t.Fatal("JSON response broken")
		}
		if path != "/search" && (!strings.HasPrefix(w.Header().Get("Content-Type"), "text/event-stream") || strings.Count(w.Body.String(), "event: source") != 2 || !strings.Contains(w.Body.String(), "event: done")) {
			t.Fatal(w.Body.String())
		}
	}
}
func TestSampleLengthIsNotFileSize(t *testing.T) {
	for _, size := range []string{"", "bytes 0-1023/*", "bytes 0-1023/invalid"} {
		res := http.Response{StatusCode: 206, Header: http.Header{"Content-Range": {size}}, ContentLength: 1024}
		if n := objectBytes(&res); n != 0 {
			t.Fatal(fmt.Sprintf("%s -> %d", size, n))
		}
	}
}
