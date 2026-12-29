package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// The sync tool stores only metadata. Validate every link again at load time,
// and never trust an imported verification status, file list or source.
type catalogRecord struct {
	title, key, typ, link string
}
type catalogs map[string]map[string][]catalogRecord

func loadCatalogs(dir string) (catalogs, error) {
	out := catalogs{}
	if dir == "" {
		return out, nil
	}
	for _, name := range []string{"scenlinx", "acoooder", "leobba"} {
		f, err := os.Open(filepath.Join(dir, name+".jsonl"))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		scan := bufio.NewScanner(f)
		for scan.Scan() {
			var row struct{ Title, URL, Kind string }
			if json.Unmarshal(scan.Bytes(), &row) != nil || row.Title == "" {
				continue
			}
			typ := driveType(row.URL)
			if typ == "" {
				continue
			}
			link := panLink(typ, row.URL, "")
			if link == "" {
				continue
			}
			if out[row.Kind] == nil {
				out[row.Kind] = map[string][]catalogRecord{}
			}
			key := "index:" + name
			out[row.Kind][key] = append(out[row.Kind][key], catalogRecord{row.Title, norm(row.Title), typ, link})
		}
		f.Close()
		if err := scan.Err(); err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
	}
	return out, nil
}

func driveType(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || !sharePath.MatchString(u.Path) {
		return ""
	}
	host := strings.ToLower(u.Host)
	if host == "pan.quark.cn" {
		return "quark"
	}
	for typ, hosts := range shareHosts {
		if slices.Contains(hosts, host) {
			return typ
		}
	}
	return ""
}

func driveItem(title, link, typ string) Item {
	state := "link"
	if browserDrive(typ) {
		state = "unchecked"
	}
	return item(title, link, typ, state)
}

func catalogSearch(records []catalogRecord) fetcher {
	return func(ctx context.Context, q Query) ([]Item, error) {
		types := q.panTypes()
		terms := []string{norm(q.Q)}
		for _, s := range q.Aliases {
			terms = append(terms, norm(s))
		}
		var rows []Item
		seen := map[string]bool{}
		for _, v := range records {
			if ctx.Err() != nil {
				return rows, ctx.Err()
			}
			if !slices.Contains(types, v.typ) || seen[v.link] {
				continue
			}
			for _, term := range terms {
				if term != "" && strings.Contains(v.key, term) {
					rows = append(rows, driveItem(v.title, v.link, v.typ))
					seen[v.link] = true
					break
				}
			}
			if len(rows) >= 160 {
				break
			}
		}
		return rows, nil
	}
}

var noteURL = regexp.MustCompile(`https?://[^\s]+`)

// Channel posts may be compilations with many unrelated links. Require the
// link's own title to contain a search term, not merely the surrounding post.
func driveTitle(q Query, note string) string {
	title := strings.TrimSpace(noteURL.ReplaceAllString(note, ""))
	if title == "" || !q.match(title) {
		return ""
	}
	return title
}

// A share has the same identity across host aliases and tracking parameters.
// Keep the original usable URL and prefer a copy with an included passcode.
func driveIdentity(v Item) (string, bool) {
	if !browserDrive(v.Type) {
		return v.URL, false
	}
	target := checkURL(v.Type, v.URL)
	if target == "" {
		return v.URL, false
	}
	u, _ := url.Parse(target)
	return v.Type + ":" + strings.TrimSuffix(u.Path, "/"), u.RawQuery != ""
}

// Advertise only supported offline channels when no live search adapter is configured.
func (c catalogs) channels() map[string][]string {
	result := map[string][]string{}
	for kind, sources := range c {
		for _, records := range sources {
			for _, v := range records {
				if !slices.Contains(result[kind], v.typ) {
					result[kind] = append(result[kind], v.typ)
				}
			}
		}
		slices.Sort(result[kind])
	}
	return result
}
