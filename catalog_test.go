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

func TestLocalCatalog(t *testing.T) {
	dir := t.TempDir()
	doc := `{"kind":"film","title":"A Movie 4K","url":"https://pan.baidu.com/s/file01?pwd=abcd","state":"file_match"}
{"kind":"film","title":"A Movie","url":"https://pan.baidu.com.evil.example/s/file02"}
{"kind":"film","title":"A Movie","url":"https://pan.quark.cn/s/share01"}
{"kind":"film","title":"Unrelated","url":"https://pan.baidu.com/s/file03"}
{"kind":"book","title":"A Movie","url":"https://pan.baidu.com/s/file04"}
`
	if err := os.WriteFile(filepath.Join(dir, "leobba.jsonl"), []byte(doc), 0600); err != nil {
		t.Fatal(err)
	}
	catalogs, err := loadCatalogs(dir)
	if err != nil {
		t.Fatal(err)
	}
	e := Engine{catalogs: catalogs}
	q := Query{Kind: "film", Q: "电影", Aliases: []string{"A Movie"}, Channels: []string{"baidu"}}
	r := e.search(context.Background(), q, e.providers(q))
	if r.Unique != 1 || r.Items[0].State != "unchecked" || r.Items[0].Type != "baidu" || r.Items[0].Sources[0] != "index:leobba" {
		t.Fatal(r)
	}
	q.Channels = []string{"official"}
	if e.providers(q)["index:leobba"] != nil {
		t.Fatal("official-only search leaked catalog")
	}
}
func TestShareMerge(t *testing.T) {
	a := driveItem("a", "https://115cdn.com/s/example?ref=x", "115")
	a.Sources = []string{"index:one"}
	b := driveItem("b", "https://115.com/s/example?password=ABCD", "115")
	b.Sources = []string{"plugin:two"}
	c := driveItem("c", "https://pan.baidu.com/s/example", "baidu")
	for _, rows := range [][]Item{{a, b, c}, {b, a, c}} {
		result := merge(rows)
		if len(result) != 2 || result[0].URL != b.URL || len(result[0].Sources) != 2 {
			t.Fatal(result)
		}
	}
}
func TestOriginDiversity(t *testing.T) {
	var items []Item
	for i := 0; i < 20; i++ {
		it := driveItem("x", fmt.Sprintf("%s%06d", quark, i), "quark")
		it.Sources = []string{"pan:plugin", "plugin:a"}
		items = append(items, it)
	}
	items[19].Sources = []string{"pan:tg", "tg:b"}
	items[18].Sources = []string{"reference"}
	j := driveJobs(items)
	if len(j) != 16 || j[1].ID != 19 {
		t.Fatal(j)
	}
	for _, job := range j {
		if job.ID == 18 {
			t.Fatal("reference priority")
		}
	}
	q := Query{Q: "星际穿越"}
	if driveTitle(q, "宇宙科普书 https://test.invalid/星际穿越") != "" || driveTitle(q, "星际穿越 4K") != "星际穿越 4K" {
		t.Fatal("bad title filter")
	}
}
func TestOllamaPublicManifests(t *testing.T) {
	e := Engine{client: &http.Client{Transport: rt(func(r *http.Request) (*http.Response, error) {
		var body string
		switch r.URL.String() {
		case "https://ollama.com/library/qwen3.5/tags":
			body = `<a href="/library/qwen3.5:4b"><a href="/library/qwen3.5:4b"><a href="/library/other:5b"><a href="/library/qwen3.5:8b">`
		case "https://registry.ollama.ai/v2/library/qwen3.5/manifests/4b":
			body = `{"layers":[{"mediaType":"application/vnd.ollama.image.model","from":"model.gguf","size":456}]}`
		case "https://registry.ollama.ai/v2/library/qwen3.5/manifests/8b":
			body = `{"layers":[{"mediaType":"application/vnd.ollama.image.license","size":777}]}`
		default:
			t.Error(r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}}
	rows, err := e.ollama(context.Background(), Query{Q: "Qwen/Qwen3.5", Verify: true})
	if err != nil || len(rows) != 2 || rows[0].State != "manifest" || rows[0].Files[0].Size != "456" || rows[1].State != "metadata" {
		t.Fatal(rows, err)
	}
	if ollamaFamily("somebody/Qwen3.5") != "" {
		t.Fatal("foreign fork")
	}
}
