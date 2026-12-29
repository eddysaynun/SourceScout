package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func testDB(t *testing.T, path string) *store {
	t.Helper()
	s, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}
func fakeDrive(_ context.Context, q Query) ([]Item, error) {
	return []Item{item("Test film collection", quark+"abcdef", "quark", "unchecked")}, nil
}
func sampleQuery() Query {
	return Query{Kind: "film", Q: "Test film", Channels: []string{"quark", "baidu"}, Verify: true, Async: true}
}

func TestDatabaseLifecycle(t *testing.T) {
	path := filepath.Join(t.TempDir(), "data with spaces", "local.sqlite")
	s := testDB(t, path)
	now := time.Unix(2000000000, 0)
	s.now = func() time.Time { return now }
	q := sampleQuery()
	ctx := context.Background()
	e := Engine{db: s}
	result := e.search(ctx, q, map[string]fetcher{"example": fakeDrive})
	if result.Cached || result.Pending != 1 || result.Verified != 0 {
		t.Fatal(result)
	}
	s.Close()

	// Reopen, claim work, then simulate a dead browser worker before saving.
	s = testDB(t, path)
	e.db = s
	s.now = func() time.Time { return now }
	take := func(n int) []task {
		t.Helper()
		batch, err := s.take(browserLane, 10)
		if err != nil || len(batch) != n {
			t.Fatal(err, len(batch), n)
		}
		return batch
	}
	old := take(1)[0]
	take(0)
	now = now.Add(181 * time.Second)
	fresh := take(1)[0]
	if err := s.finish(old, Check{State: "expired"}); err != nil {
		t.Fatal(err)
	}
	take(0)
	if err := s.finish(fresh, Check{State: "listed", Files: []File{{Name: "Test Film.mkv"}}}); err != nil {
		t.Fatal(err)
	}
	q.Channels = []string{"baidu", "quark"}
	result = e.search(ctx, q, nil)
	if !result.Cached || result.Pending != 0 || result.Verified != 1 || result.Items[0].ExpiresAt-now.Unix() != 43200 {
		t.Fatal(result)
	}
	take(0)

	// Reclassify the same raw evidence for an unrelated query and another kind.
	other := q
	other.Q = "collection"
	r := e.search(ctx, other, map[string]fetcher{"local": s.local})
	if r.Cached || r.Verified != 0 || r.LiveURLs != 0 || r.Items[0].State != "listed" {
		t.Fatal(r)
	}
	other.Kind = "book"
	r = e.search(ctx, other, map[string]fetcher{"example": fakeDrive})
	if r.Items[0].State != "wrong_type" {
		t.Fatal(r)
	}
	other.Channel = "uc"
	other.Channels = nil
	if rows, err := s.local(ctx, other); err != nil || len(rows) > 0 {
		t.Fatal(err, rows)
	}
	take(0)

	// Expiry invalidates a previous success before the worker rechecks it.
	now = now.Add(12 * time.Hour)
	if _, err := s.snapshot(q, false); err != sql.ErrNoRows {
		t.Fatal(err)
	}
	job := take(1)[0]
	r = e.search(ctx, q, map[string]fetcher{"local": s.local})
	if r.Verified != 0 || r.Pending != 1 || r.Items[0].State != "unchecked" {
		t.Fatal(r)
	}
	if err := s.finish(job, Check{State: "expired"}); err != nil {
		t.Fatal(err)
	}
	r = e.search(ctx, q, nil)
	if r.Verified != 0 || r.Pending != 0 || r.Items[0].State != "expired" {
		t.Fatal(r)
	}
	now = now.Add(24 * time.Hour)
	job = take(1)[0]
	if err := s.finish(job, Check{State: "unknown"}); err != nil {
		t.Fatal(err)
	}
	now = now.Add(29 * time.Minute)
	take(0)
	now = now.Add(time.Minute)
	job = take(1)[0]
	if err := s.finish(job, Check{State: "unknown"}); err != nil {
		t.Fatal(err)
	}
	now = now.Add(31 * time.Minute)
	take(0)
	now = now.Add(30 * time.Minute)
	job = take(1)[0]
	if err := s.finish(job, Check{State: "listed"}); err != nil {
		t.Fatal(err)
	}
	now = now.Add(3 * 24 * time.Hour)
	take(0)
	r = e.search(ctx, q, map[string]fetcher{"local": s.local})
	if r.Pending != 1 {
		t.Fatal(r)
	}
	take(1)
}

func TestDatabaseQueueAndIsolation(t *testing.T) {
	s := testDB(t, filepath.Join(t.TempDir(), "db"))
	e := Engine{db: s}
	q := sampleQuery()
	q.Verify = false
	q.Channel = "quark"
	q.Channels = nil
	e.search(context.Background(), q, map[string]fetcher{"live": fakeDrive})
	q.IncludeKnown = true
	q.Q = "other"
	e.search(context.Background(), q, map[string]fetcher{"reference": fakeDrive})
	if _, err := s.snapshot(q, true); err != sql.ErrNoRows {
		t.Fatal(err)
	}
	if counts, err := s.counts(); err != nil || counts["pending"] != 0 {
		t.Fatal(counts, err)
	}
	q = sampleQuery()
	many := func(_ context.Context, q Query) ([]Item, error) {
		var out []Item
		for i := range 85 {
			out = append(out, item("Test film", quark+fmt.Sprintf("%06d", i), "quark", "unchecked"))
		}
		return out, nil
	}
	var wg sync.WaitGroup
	for i := range 5 {
		wg.Go(func() {
			q2 := q
			q2.Aliases = []string{fmt.Sprint(i)}
			r := e.search(context.Background(), q2, map[string]fetcher{"live": many})
			if r.Pending != 85 {
				t.Error(r.Pending)
			}
		})
	}
	wg.Wait()
	if counts, err := s.counts(); err != nil || counts["pending"] != 85 {
		t.Fatal(counts, err)
	}
	for _, n := range []int{16, 16, 16, 16, 16, 5, 0} {
		batch, err := s.take(browserLane, 16)
		if err != nil || len(batch) != n {
			t.Fatal(err, len(batch))
		}
	}
	a := driveItem("Test", "https://pan.baidu.com/s/example?pwd=code", "baidu")
	b := driveItem("Test", "https://pan.baidu.com/s/example", "baidu")
	if targetID(a) == targetID(b) {
		t.Fatal("share codes must not leak across observations")
	}
}

func TestBackgroundHTTPAndStatus(t *testing.T) {
	s := testDB(t, filepath.Join(t.TempDir(), "db"))
	e := Engine{db: s, client: &http.Client{Transport: rt(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("%PDF-1.4"))}, nil
	})}}
	q := Query{Kind: "paper", Q: "test", Verify: true, Async: true}
	reqCtx, stop := context.WithCancel(context.Background())
	r := e.search(reqCtx, q, map[string]fetcher{"papers": func(context.Context, Query) ([]Item, error) {
		return []Item{item("test", "https://arxiv.org/pdf/123", "pdf", "unchecked")}, nil
	}})
	stop()
	if r.Pending != 1 {
		t.Fatal(r)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); e.runWorker(ctx, httpLane) }()
	defer func() { cancel(); <-done }()
	handler := e.routes()
	data, _ := json.Marshal(q)
	for range 100 {
		req := httptest.NewRequest("POST", "/search/status", strings.NewReader(string(data)))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		var result Result
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err, w.Code)
		}
		if result.Verified == 1 && result.Pending == 0 && result.Items[0].State == "bytes" {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("worker didn't complete")
}
