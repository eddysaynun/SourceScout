package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestSelectedProviders(t *testing.T) {
	e := Engine{pan: "http://localhost"}
	for _, tt := range []struct {
		q    Query
		want []string
	}{
		{Query{Kind: "film"}, []string{"wikidata", "web:dizhu", "pan:tg", "pan:plugin"}},
		{Query{Kind: "book"}, []string{"openlibrary", "wikisource", "d2l"}},
		{Query{Kind: "film", Channel: "quark"}, []string{"web:dizhu", "pan:tg", "pan:plugin"}},
		{Query{Kind: "film", Channels: []string{"baidu", "115"}}, []string{"pan:tg", "pan:plugin"}},
		{Query{Kind: "film", Channels: []string{"official", "magnet"}}, []string{"wikidata", "pan:tg", "pan:plugin"}},
	} {
		tt.q.Q = "test"
		if err := tt.q.validate(); err != nil {
			t.Fatal(err)
		}
		p := e.providers(tt.q)
		if len(p) != len(tt.want) {
			t.Fatal(tt.q, p)
		}
		for _, k := range tt.want {
			if p[k] == nil {
				t.Fatal(tt.q, k)
			}
		}
	}
	for _, q := range []Query{
		{Channels: []string{"quark", "quark"}},
		{Channels: []string{"unknown"}},
		{Channel: "quark", Channels: []string{"baidu"}},
	} {
		q.Kind, q.Q = "film", "test"
		if q.validate() == nil {
			t.Fatal(q)
		}
	}
}
func TestMultiChannelSearch(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Types []string `json:"cloud_types"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || !slices.Equal(body.Types, []string{"baidu", "115"}) {
			t.Error(body, err)
		}
		fmt.Fprint(w, `{"code":0,"data":{"merged_by_type":{
   "quark":[{"url":"https://pan.quark.cn/s/abcDEF"}],
   "baidu":[{"url":"http://pan.baidu.com/s/abc","password":"ABCD"},{"url":"https://pan.baidu.com.invalid/s/abc"}],
   "115":[{"url":"https://115cdn.com/s/abc?password=test"}]}}}`)
	}))
	defer srv.Close()
	e := Engine{client: srv.Client(), pan: srv.URL}
	q := Query{Kind: "film", Q: "test", Verify: true, Channels: []string{"baidu", "115"}}
	r := e.search(context.Background(), q, e.providers(q))
	if r.Raw != 4 || r.Unique != 2 || r.Verified != 0 {
		t.Fatal(r)
	}
	for _, v := range r.Items {
		if v.State != "link" || len(v.Sources) != 2 || (v.URL != "https://pan.baidu.com/s/abc?pwd=ABCD" && v.URL != "https://115cdn.com/s/abc?password=test") {
			t.Fatal(v)
		}
	}
}
func TestChannelLinks(t *testing.T) {
	for _, tc := range []struct {
		typ, raw string
		ok       bool
	}{
		{"magnet", "magnet:?xt=urn:btih:" + strings.Repeat("a", 40), true},
		{"magnet", "magnet:?xt=urn:btih:foo", false},
		{"ed2k", "ed2k://|file|example.iso|1024|" + strings.Repeat("f", 32) + "|/", true},
		{"ed2k", "ed2k://|server|example|/", false},
		{"baidu", "https://evil.test@pan.baidu.com/s/abc", false},
		{"115", "javascript:alert(1)", false},
		{"aliyun", "https://www.alipan.com/s/example", true},
		{"aliyun", "https://pan.baidu.com/s/abc", false},
	} {
		if (panLink(tc.typ, tc.raw, "") != "") != tc.ok {
			t.Error(tc)
		}
	}
}
func TestModelFamily(t *testing.T) {
	e := Engine{client: &http.Client{Transport: rt(func(r *http.Request) (*http.Response, error) {
		code, body := 200, ""
		switch r.URL.Path {
		case "/api/models/Qwen/Qwen3.5":
			code = 401
		case "/api/v1/models/Qwen/Qwen3.5":
			code = 404
		case "/api/models":
			if r.URL.Query().Get("author") != "Qwen" || r.URL.Query().Get("search") != "Qwen3.5" {
				t.Error(r.URL)
			}
			body = `[{"id":"Qwen/Qwen3.5-4B"},{"id":"Other/Qwen3.5-4B"},{"id":"Qwen/other"},{"id":"Qwen/Qwen3.5-4B"},{"id":"Qwen/../Qwen3.5"}]`
		case "/api/v1/models":
			if r.Method != "PUT" {
				t.Error(r.Method)
			}
			body = `{"Code":200,"Data":{"Models":[{"Path":"Qwen","Name":"Qwen3.5-4B"},{"Path":"Other","Name":"Qwen3.5-4B"}]}}`
		case "/api/models/Qwen/Qwen3.5-4B":
			body = `{"id":"Qwen/Qwen3.5-4B","siblings":[{"rfilename":"model.safetensors","size":123}]}`
		case "/api/v1/models/Qwen/Qwen3.5-4B":
			body = `{"Data":{"Path":"Qwen","Name":"Qwen3.5-4B"}}`
		case "/api/v1/models/Qwen/Qwen3.5-4B/repo/files":
			body = `{"Data":{"Files":[{"Name":"model.safetensors","Size":123}]}}`
		default:
			t.Error(r.URL)
			code = 500
		}
		return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}}
	for _, name := range []string{"Qwen/Qwen3.5", "Qwen/Qwen3.5-4B"} {
		q := Query{Kind: "model", Q: name, Verify: true}
		r := e.search(context.Background(), q, e.providers(q))
		if r.Unique != 2 || r.Verified != 2 {
			t.Fatal(r)
		}
		for _, v := range r.Items {
			if v.Title != "Qwen/Qwen3.5-4B" || v.State != "manifest" {
				t.Fatal(v)
			}
		}
	}
}
