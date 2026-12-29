package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestStrictBooks(t *testing.T) {
	q := Query{Q: "三体", Aliases: []string{"三體"}}
	if q.exact("三体商贸有限公司判决书") || !q.exact("《三體》") {
		t.Fatal("title matching")
	}
}
func TestSameIDAndMirror(t *testing.T) {
	a := item("book", quark+"123456", "quark", "file_match")
	a.Files = []File{{"book.pdf", "4 MB", "2026-12-12"}}
	b := a
	b.Sources = []string{"tg"}
	a.Sources = []string{"web"}
	c := a
	c.URL = quark + "234567"
	d := c
	d.URL = quark + "567891"
	d.Files = []File{{"book.pdf", "5 MB", "2026-12-12"}}
	r := Result{Query: Query{Kind: "book"}, Items: merge([]Item{a, b, c, d})}
	rank(&r)
	if len(r.Items) != 3 || len(r.Items[0].Sources) != 2 || r.Verified != 2 || r.Groups != 2 || len(r.Items[0].Mirrors) != 1 {
		t.Fatal(r)
	}
}
func TestClassify(t *testing.T) {
	q := Query{Kind: "film", Q: "电影名", Aliases: []string{"Sample Movie"}}
	for _, c := range []struct{ folder, file, size, want string }{
		{"电影名", "传送门.docx", "18KB", "wrong_type"},
		{"电影名", "trailer.txt", "800B", "wrong_type"},
		{"电影名", "film.mkv", "1G", "file_match"},
		{"其他", "sample.movie.2026.MP4", "2G", "file_match"},
		{"其他", "unrelated.mkv", "3G", "listed"},
		{"电影名", "第二层", "2项", "unknown"},
	} {
		check := classify(q, Check{State: "listed", Folder: c.folder, Files: []File{{Name: c.file, Size: c.size}}})
		if check.State != c.want {
			t.Error(c, check)
		}
	}
	if classify(q, Check{State: "expired"}).State != "expired" {
		t.Fatal("lost failure state")
	}
}
func TestFanout(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	done := make(chan struct{})
	providers := map[string]fetcher{
		"a": func(ctx context.Context, q Query) ([]Item, error) {
			select {
			case <-done:
				return []Item{item("a", "https://a", "catalog", "metadata")}, nil
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		},
		"b": func(ctx context.Context, q Query) ([]Item, error) { close(done); return nil, errors.New("unavailable") },
	}
	r := new(Engine).search(ctx, Query{}, providers)
	if len(r.Items) != 1 || r.Stats[1].Error == "" {
		t.Fatal(r)
	}
}
func TestPan(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"code":0,"data":{"merged_by_type":{"quark":[{"url":"https://pan.quark.cn/s/abcDEF?foo=2","source":"tg:x","note":"foo"},{"url":"https://example.org/s/abcDEF"}]}}}`)
	}))
	defer s.Close()
	e := Engine{client: s.Client(), pan: s.URL}
	rows, err := e.pansou("tg")(context.Background(), Query{Q: "foo", Kind: "film"})
	if err != nil || len(rows) != 1 || rows[0].URL != quark+"abcDEF" {
		t.Fatal(rows, err)
	}
}

type rt func(*http.Request) (*http.Response, error)

func (f rt) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestProbe(t *testing.T) {
	for _, c := range []struct{ url, body, state string }{
		{"https://arxiv.org/pdf/123", "%PDF-1.4", "bytes"},
		{"https://arxiv.org/pdf/123", "<html>please login</html>", "unknown"},
		{"http://127.0.0.1/", "%PDF-1.4", "unknown"},
	} {
		e := Engine{client: &http.Client{Transport: rt(func(r *http.Request) (*http.Response, error) {
			if r.Header.Get("Range") != "bytes=0-1023" || r.URL.Host != "arxiv.org" {
				t.Fatal(r)
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(c.body))}, nil
		})}}
		v := item("title", c.url, "pdf", "unchecked")
		e.probe(context.Background(), &v)
		if v.State != c.state {
			t.Fatal(v)
		}
	}
}
func TestBadInput(t *testing.T) {
	for _, data := range []string{`{}`, `{"kind":"film","q":"hi","url":"https://example.org"}`, `{"kind":"film","q":"hi"}{}`, `{"kind":"film","q":"hi","channel":"other"}`} {
		req := httptest.NewRequest("POST", "/search", strings.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		new(Engine).routes().ServeHTTP(w, req)
		if w.Code != 400 {
			t.Fatal(w.Code, data)
		}
	}
}
func BenchmarkMerge1000(b *testing.B) {
	in := make([]Item, 1000)
	for i := range in {
		in[i] = item("x", fmt.Sprint(i%500), "quark", "unchecked")
		in[i].Sources = []string{"a"}
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if len(merge(in)) != 500 {
			b.Fatal("size")
		}
	}
}

func TestProviderHashAndReference(t *testing.T) {
	a := item("installer", "https://a", "installer", "bytes")
	a.SHA = cleanSHA(strings.Repeat("a", 64))
	b := a
	b.URL = "https://b"
	c := item("title", "https://c", "quark", "file_match")
	c.Sources = []string{"reference"}
	r := Result{Items: []Item{a, b, c}}
	rank(&r)
	if r.Groups != 2 || r.LiveURLs != 2 || r.LiveVerified != 1 || r.Verified != 2 || cleanSHA("no_check") != "" {
		t.Fatal(r)
	}
}
