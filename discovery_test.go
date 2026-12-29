package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSourceQualityAndReservedSlots(t *testing.T) {
	s := testDB(t, filepath.Join(t.TempDir(), "queue"))
	ctx := context.Background()
	e := Engine{db: s}
	q := sampleQuery()
	var items []Item
	for i, src := range []string{"tg:old", "tg:good", "tg:old", "tg:good"} {
		v := driveItem("Test film", quark+fmt.Sprintf("sample%d", i), "quark")
		v.Sources = []string{src, "pan:tg"}
		items = append(items, v)
	}
	e.search(ctx, q, map[string]fetcher{"pan:tg": func(context.Context, Query) ([]Item, error) { return items, nil }})
	urgent, err := s.claim(browserLane, 6, true)
	if err != nil || len(urgent) != 2 {
		t.Fatal(len(urgent), err)
	}
	other, err := s.take(browserLane, 6)
	if err != nil || len(other) != 2 {
		t.Fatal(len(other), err)
	}
	for _, j := range append(urgent, other...) {
		c := Check{State: "expired"}
		if strings.HasSuffix(j.id, "1") || strings.HasSuffix(j.id, "3") {
			c.State = "listed"
		}
		if err = s.finish(j, c); err != nil {
			t.Fatal(err)
		}
	}
	scores := s.scores()
	if len(scores) != 2 || scores["tg:good"].Score != 67 || scores["tg:old"].Score != 33 {
		t.Fatal(scores)
	}
	if priorityOrder(q, items, scores)[1] != 0 {
		t.Fatal("failed to prefer good source")
	}
}

func TestIncrementalFeeds(t *testing.T) {
	s := testDB(t, filepath.Join(t.TempDir(), "feeds"))
	f := feed{"film", "Demo"}
	e := Engine{db: s}
	post := func(id int) string {
		return fmt.Sprintf(`<div data-post="demo/%d"><div class="tgme_widget_message_text js-message_text"><b>测试影片 (%d)</b><br><a href="https://pan.quark.cn/s/sample%d?foo=1">资源</a><a href="http://example.com/s/injected">other</a></div></div>`, id, 2025, id)
	}
	phase := 1
	e.client = &http.Client{Transport: rt(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "t.me" {
			t.Fatal("bad host")
		}
		page := post(1)
		if phase == 2 {
			page = post(5) + post(4) + post(3)
			if r.URL.Query().Get("before") == "3" {
				page = post(2) + post(1)
			}
		}
		if phase == 3 {
			page = "private"
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(page))}, nil
	})}
	for _, i := range []int{1, 1, 2, 2, 3} {
		phase = i
		err := e.collect(context.Background(), f)
		if (err != nil) != (i == 3) {
			t.Fatal(i, err)
		}
	}
	var cursor int
	if err := s.QueryRow("SELECT cursor FROM feeds").Scan(&cursor); err != nil || cursor != 5 {
		t.Fatal(cursor, err)
	}
	counts, _ := s.counts()
	if counts["resources"] != 5 || counts["pending"] != 4 {
		t.Fatal(counts)
	}
	batch, err := s.take(browserLane, 8)
	if err != nil || len(batch) != 4 {
		t.Fatal(err)
	}
	for _, j := range batch {
		if strings.Contains(j.id, "?") || j.v.Title != "测试影片" {
			t.Fatal(j)
		}
		if err = s.finish(j, Check{State: "listed", Files: []File{{Name: "测试影片.mp4"}}}); err != nil {
			t.Fatal(err)
		}
	}
	d, err := s.discover()
	if err != nil || len(d.Ready) != 1 || len(d.Trending) != 0 {
		t.Fatal(d, err)
	}
	w := httptest.NewRecorder()
	e.home(w, httptest.NewRequest(http.MethodGet, "/discover", nil))
	if err := json.Unmarshal(w.Body.Bytes(), &d); err != nil || strings.Join(d.CatalogChannels["film"], ",") != "quark" {
		t.Fatal(d.CatalogChannels, err)
	}
	if _, err = parseFeeds("film:../other"); err == nil {
		t.Fatal("invalid feed allowed")
	}
}

func TestSearchHeat(t *testing.T) {
	s := testDB(t, filepath.Join(t.TempDir(), "heat"))
	now := time.Unix(2000000000, 0)
	s.now = func() time.Time { return now }
	e := Engine{db: s, slots: make(chan struct{}, 1)}
	h := e.routes()
	query := Query{Kind: "book", Q: "Test", Channel: "baidu", Async: true}
	search := func(q Query, web bool, path string) {
		b, _ := json.Marshal(q)
		r := httptest.NewRequest("POST", path, strings.NewReader(string(b)))
		r.Header.Set("Content-Type", "application/json")
		if web {
			r.Header.Set("X-SourceScout", "web")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatal(w.Code)
		}
	}
	search(query, true, "/search/stream")
	search(query, true, "/search/status")
	search(query, false, "/search")
	query.Q = "test"
	search(query, true, "/search/stream")
	query.Q = "https://example.com/?pwd=1234"
	search(query, true, "/search/stream")
	d, err := s.discover()
	if err != nil || len(d.Trending) != 1 || d.Trending[0].Count != 2 {
		t.Fatal(d, err)
	}
	now = now.Add(7 * 24 * time.Hour)
	d, err = s.discover()
	if err != nil || len(d.Trending) != 0 {
		t.Fatal(d, err)
	}
}

func TestStreamEarlyEvidence(t *testing.T) {
	s := testDB(t, filepath.Join(t.TempDir(), "first"))
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	e := Engine{db: s}
	released := make(chan struct{})
	found := false
	go func() {
		select {
		case <-s.wake[browserLane]:
			jobs, err := s.take(browserLane, 2)
			if err != nil || len(jobs) != 1 {
				t.Error(err)
				return
			}
			if err = s.finish(jobs[0], Check{State: "listed", Files: []File{{Name: "Test film.mp4"}}}); err != nil {
				t.Error(err)
			}
		case <-ctx.Done():
		}
	}()
	r := e.run(ctx, sampleQuery(), map[string]fetcher{"pan:plugin": fakeDrive, "slow": func(ctx context.Context, q Query) ([]Item, error) {
		select {
		case <-released:
		case <-ctx.Done():
		}
		return nil, nil
	}}, func(event string, payload any) {
		if event == "checked" && payload.(Item).State == "file_match" && !found {
			found = true
			close(released)
		}
	})
	if !found || ctx.Err() != nil || r.Verified != 1 {
		t.Fatal(found, ctx.Err(), r)
	}
}
