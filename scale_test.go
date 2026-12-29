package main

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestIndependentHistory(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "data")
	f := feed{"film", "Demo"}
	pages := map[string][]int{"": {10, 9}, "9": {8, 7}, "7": {6, 5}}
	e := &Engine{db: testDB(t, path), client: &http.Client{Transport: rt(func(r *http.Request) (*http.Response, error) {
		var page strings.Builder
		for _, n := range pages[r.URL.Query().Get("before")] {
			fmt.Fprintf(&page, `<div data-post="Demo/%d"><div class="tgme_widget_message_text">Movie %d<br><a href="https://pan.quark.cn/s/sample%d">link</a></div></div>`, n, n, n)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(page.String()))}, nil
	})}}
	if err := e.collect(ctx, f); err != nil {
		t.Fatal(err)
	}
	if err := e.backfillPage(ctx, f, 1); err != nil {
		t.Fatal(err)
	}
	if err := e.db.Close(); err != nil {
		t.Fatal(err)
	}
	e.db = testDB(t, path)
	pages[""] = []int{11, 10}
	if err := e.collect(ctx, f); err != nil {
		t.Fatal(err)
	}
	assert := func(oldest, depth, count int) {
		t.Helper()
		var high, low, n, total int
		err := e.db.QueryRow("SELECT cursor,oldest,pages,(SELECT count(*) FROM discoveries) FROM feeds JOIN history USING(name,kind)").Scan(&high, &low, &n, &total)
		if err != nil || high != 11 || low != oldest || n != depth || total != count {
			t.Fatal(err, high, low, n, total)
		}
	}
	if err := e.backfillPage(ctx, f, 1); err != nil {
		t.Fatal(err)
	}
	assert(7, 1, 5)
	if err := e.backfillPage(ctx, f, 2); err != nil {
		t.Fatal(err)
	}
	assert(5, 2, 7)
	pages["5"] = []int{7, 5}
	if err := e.backfillPage(ctx, f, 3); err == nil {
		t.Fatal("stalled cursor")
	}
	assert(5, 2, 7)
}

func TestSourceTypes(t *testing.T) {
	body := `<div data-post="Demo/7"><div class="tgme_widget_message_text">合集分享<br>影片甲<br>链接：<a href="https://cloud.189.cn/t/abc">https://cloud.189.cn/t/abc（访问码：abcd）</a><br>影片乙<br>链接：https://cloud.189.cn/t/def</div></div>`
	posts, err := parsePosts(strings.NewReader(body), feed{"film", "Demo"})
	if err != nil || len(posts) != 1 || len(posts[0].items) != 2 {
		t.Fatal(err, posts)
	}
	a, b := posts[0].items[0], posts[0].items[1]
	if a.Title != "影片甲" || a.AccessCode != "abcd" || b.Title != "影片乙" || targetID(a) != "" {
		t.Fatal(a, b)
	}
	if driveType("https://yun.139.com/shareweb/#/w/i/test") != "mobile" {
		t.Fatal("mobile")
	}
	for _, v := range []Item{
		officialPost("paper", "Example", "https://arxiv.org/abs/2201.12345"),
		officialPost("model", "", "https://huggingface.co/test/model"),
	} {
		if targetID(v) == "" {
			t.Fatal(v)
		}
	}
	for _, u := range []string{"https://huggingface.co/blog/no", "https://huggingface.co/x/y/../../z", "https://huggingface.co@localhost/x/y"} {
		if officialPost("model", "", u).URL != "" {
			t.Fatal(u)
		}
	}
}

func TestSystemsAndIndexes(t *testing.T) {
	dir := t.TempDir()
	err := os.WriteFile(filepath.Join(dir, "papers.jsonl"), []byte(`{"kind":"paper","title":"Example","url":"https://arxiv.org/pdf/2001.12345"}
{"kind":"paper","title":"Example","url":"https://other.invalid/pdf/2001.12345"}
`), 0600)
	if err != nil {
		t.Fatal(err)
	}
	c, err := loadCatalogs(dir)
	if err != nil || c.counts()["public:papers"] != 1 {
		t.Fatal(c, err)
	}
	e := Engine{catalogs: c, client: &http.Client{Transport: rt(func(r *http.Request) (*http.Response, error) {
		body := `href="debian-12.1.0-amd64-netinst.iso.torrent" href="/releng/releases/2026.01.01/torrent/"`
		if r.URL.Host == "fedoraproject.org" {
			body = `[{"version":"42","variant":"Workstation","arch":"x86_64","size":"1234","link":"https://download.fedoraproject.org/pub/fedora/linux/releases/42/example.iso"}]`
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}}
	q := Query{Kind: "paper", Q: "Example"}
	rows, err := e.providers(q)["public:papers"](context.Background(), q)
	if err != nil || len(rows) != 1 || rows[0].State != "unchecked" {
		t.Fatal(rows, err)
	}
	q.Channel = "quark"
	if e.providers(q)["public:papers"] != nil {
		t.Fatal("official source leaked")
	}
	for title, typ := range map[string]string{"Arch Linux": "torrent", "Debian": "torrent", "Debian 10": "catalog", "Fedora": "iso", "Windows 11": "catalog", "macOS": "catalog"} {
		for _, kind := range []string{"software", "linux"} {
			q := Query{Kind: kind, Q: title}
			rows, err := e.providers(q)["systems"](context.Background(), q)
			if err != nil || len(rows) != 1 || rows[0].Type != typ {
				t.Fatal(title, rows, err)
			}
		}
	}
	if e.providers(Query{Kind: "software", Q: "firefox"})["homebrew"] == nil {
		t.Fatal("app routing")
	}
}

func TestPartialRefresh(t *testing.T) {
	dir := t.TempDir()
	worker := filepath.Join(dir, "refresh")
	err := os.WriteFile(worker, []byte(`#!/bin/sh
echo '{"kind":"paper","title":"Success","url":"https://arxiv.org/pdf/2001.00001"}' > "$2/papers.jsonl"
exit 1
`), 0700)
	if err != nil {
		t.Fatal(err)
	}
	e := Engine{python: worker}
	e.syncIndexes(context.Background(), dir)
	if e.currentCatalogs().counts()["public:papers"] != 1 {
		t.Fatal("partial sync ignored")
	}
}
