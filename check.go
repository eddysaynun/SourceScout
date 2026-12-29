package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os/exec"
	"path"
	"slices"
	"strconv"
	"strings"
)

var exts = map[string][]string{
	"film":     {".mp4", ".mkv", ".avi", ".mov", ".m4v", ".webm", ".ts"},
	"book":     {".pdf", ".epub", ".mobi", ".azw3", ".djvu"},
	"paper":    {".pdf"},
	"software": {".dmg", ".pkg", ".exe", ".deb", ".rpm", ".msi", ".appimage", ".iso", ".torrent"},
	"model":    {".gguf", ".safetensors"},
	"linux":    {".torrent", ".iso"},
}

func validExt(kind, name string) bool {
	return slices.Contains(exts[kind], strings.ToLower(path.Ext(name)))
}
func classify(q Query, c Check) Check {
	if c.State != "listed" {
		return c
	}
	matches := q.match(c.Folder)
	hasFile := false
	nested := false
	for _, f := range c.Files {
		if strings.HasSuffix(f.Size, "项") || f.Size == "文件夹" {
			nested = true
			continue
		}
		if validExt(q.Kind, f.Name) {
			hasFile = true
			matches = matches || q.match(f.Name)
		}
		if strings.HasSuffix(strings.ToLower(f.Name), ".nfo") {
			matches = matches || q.match(f.Name)
		}
	}
	switch {
	case hasFile && matches:
		c.State = "file_match"
		c.Reason = ""
	case hasFile:
		c.Reason = "file type present, identity uncertain"
	case nested && c.Reason == "directory visible":
		c.State = "share_open"
	case nested || len(c.Files) >= 80 || len(c.Files) == 0:
		c.State = "unknown"
		c.Reason = "partial directory"
	default:
		c.State = "wrong_type"
		c.Reason = "required type absent"
	}
	return c
}

type driveJob struct {
	ID   int    `json:"id"`
	Type string `json:"type"`
	URL  string `json:"url"`
}

func (e *Engine) list(ctx context.Context, jobs []driveJob, accept func(int, Check)) error {
	select {
	case e.browser <- struct{}{}:
		defer func() { <-e.browser }()
	case <-ctx.Done():
		return ctx.Err()
	}
	cmd := exec.CommandContext(ctx, e.python, "scripts/drives.py")
	b, _ := json.Marshal(jobs)
	cmd.Stdin = bytes.NewReader(b)
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	dec := json.NewDecoder(pipe)
	for {
		var row struct {
			ID    int
			Check Check
		}
		err = dec.Decode(&row)
		if err != nil {
			break
		}
		accept(row.ID, row.Check)
	}
	if err != io.EOF {
		_ = cmd.Process.Kill()
	}
	if waitErr := cmd.Wait(); waitErr != nil {
		return fmt.Errorf("check Playwright/Chrome: %w", waitErr)
	}
	if err != io.EOF {
		return err
	}
	return nil
}

func objectBytes(res *http.Response) int64 {
	// For HTTP 206 the content length is the sample length, not the file size.
	if res.StatusCode == http.StatusPartialContent {
		_, total, ok := strings.Cut(res.Header.Get("Content-Range"), "/")
		if ok {
			if n, err := strconv.ParseInt(total, 10, 64); err == nil && n > 0 {
				return n
			}
		}
	} else if res.StatusCode == http.StatusOK && res.ContentLength > 0 {
		return res.ContentLength
	}
	return 0
}

// No user-selected destination. Restrict redirects too, including cask URLs.
func trusted(u *url.URL) bool {
	return u.Scheme == "https" && u.User == nil && u.Port() == "" && slices.Contains([]string{
		"arxiv.org", "zh.wikisource.org", "zh.d2l.ai", "releases.ubuntu.com", "cdimage.debian.org", "archlinux.org", "github.com", "objects.githubusercontent.com",
		"release-assets.githubusercontent.com", "cdn-fastly.obsproject.com", "cdn.obsproject.com",
	}, u.Hostname())
}
func (e *Engine) probe(ctx context.Context, v *Item) {
	v.State = "unknown"
	req, err := http.NewRequestWithContext(ctx, "GET", v.URL, nil)
	if err != nil || !trusted(req.URL) {
		v.Reason = "host not on probe allowlist"
		return
	}
	req.Header.Set("User-Agent", "SourceScout/0.1 (local integration test)")
	if v.Type != "reading" {
		req.Header.Set("Range", "bytes=0-1023")
	}
	cl := *e.client
	cl.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) > 5 || !trusted(req.URL) {
			return http.ErrUseLastResponse
		}
		return nil
	}
	res, err := cl.Do(req)
	if err != nil {
		v.Reason = "probe failed"
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 206 && res.StatusCode != 200 {
		v.Reason = fmt.Sprintf("HTTP %d", res.StatusCode)
		if res.StatusCode == 404 || res.StatusCode == 410 {
			v.State = "missing"
		}
		if res.StatusCode == 401 || res.StatusCode == 403 {
			v.State = "locked"
		}
		return
	}
	limit := int64(1024)
	if v.Type == "reading" {
		limit = 384 << 10
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, limit))
	if err != nil || len(b) < 8 {
		v.Reason = "short response"
		return
	}
	switch v.Type {
	case "reading":
		if bytes.Contains(b, []byte(v.Title)) && bytes.Contains(b, []byte("mw-parser-output")) {
			v.State = "readable"
			return
		}
	case "pdf":
		if bytes.HasPrefix(b, []byte("%PDF-")) {
			v.State = "bytes"
			if n := objectBytes(res); n > 0 {
				v.SizeBytes = n
			}
			return
		}
	case "torrent":
		if b[0] == 'd' && (bytes.Contains(b, []byte("8:announce")) || (bytes.Contains(b, []byte("4:infod")) && bytes.Contains(b, []byte("12:piece length")) && bytes.Contains(b, []byte("6:pieces")))) {
			v.State = "bytes"
			if n := objectBytes(res); n > 0 {
				v.SizeBytes = n
			}
			return
		}
	case "installer":
		typ := strings.ToLower(res.Header.Get("Content-Type"))
		if (strings.Contains(typ, "octet-stream") || strings.Contains(typ, "application/x-") || strings.Contains(typ, "application/vnd.microsoft")) && !bytes.HasPrefix(bytes.TrimSpace(b), []byte("<")) {
			v.State = "bytes"
			if n := objectBytes(res); n > 0 {
				v.SizeBytes = n
			}
			return
		}
	}
	v.Reason = "unexpected content"
}
