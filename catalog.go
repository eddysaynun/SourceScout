package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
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
	for _, name := range catalogFiles {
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
			key := "index:" + name
			var typ, link string
			if name == "newmodels" || name == "downloads" {
				if row.Kind != "model" || !pathID.MatchString(row.Title) || row.URL != "https://huggingface.co/"+row.Title {
					continue
				}
				key, typ, link = "public:"+name, "model", row.URL
			} else if rule, ok := publicPaths[name]; ok {
				if row.Kind != rule.kind || !rule.link.MatchString(row.URL) {
					continue
				}
				key, typ, link = "public:"+name, rule.typ, row.URL
			} else {
				typ = driveType(row.URL)
				if typ == "" {
					continue
				}
				link = panLink(typ, row.URL, "")
			}
			if link == "" {
				continue
			}
			if out[row.Kind] == nil {
				out[row.Kind] = map[string][]catalogRecord{}
			}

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
	if err == nil && u.User == nil && (u.Scheme == "https" || u.Scheme == "http") {
		if u.Host == "cloud.189.cn" && telecomPath.MatchString(u.Path) {
			return "tianyi"
		}
		if slices.Contains(shareHosts["mobile"], u.Host) && strings.HasPrefix(u.Path, "/share") {
			return "mobile"
		}
	}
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
			if validPanType(v.typ) && !slices.Contains(types, v.typ) || seen[v.link] {
				continue
			}
			for _, term := range terms {
				if term != "" && strings.Contains(v.key, term) {
					row := driveItem(v.title, v.link, v.typ)
					switch v.typ {
					case "catalog", "model":
						row.State = "metadata"
					case "pdf":
						row.State = "unchecked"
					}
					rows = append(rows, row)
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
				if validPanType(v.typ) && !slices.Contains(result[kind], v.typ) {
					result[kind] = append(result[kind], v.typ)
				}
			}
		}
		slices.Sort(result[kind])
	}
	return result
}

var catalogFiles = []string{"scenlinx", "acoooder", "leobba", "newmodels", "downloads", "papers", "gutenberg", "casks"}
var publicPaths = map[string]struct {
	kind, typ string
	link      *regexp.Regexp
}{
	"papers":    {"paper", "pdf", regexp.MustCompile(`^https://arxiv\.org/pdf/[0-9]{4}\.[0-9]{4,5}(v[0-9]+)?$`)},
	"gutenberg": {"book", "catalog", regexp.MustCompile(`^https://www\.gutenberg\.org/ebooks/[0-9]+$`)},
	"casks":     {"software", "catalog", regexp.MustCompile(`^https://formulae\.brew\.sh/cask/[a-z0-9][a-z0-9@+._-]*$`)},
}

func (c catalogs) counts() map[string]int {
	counts := map[string]int{}
	for _, sources := range c {
		for name, rows := range sources {
			counts[name] += len(rows)
		}
	}
	return counts
}
func (e *Engine) currentCatalogs() catalogs {
	e.indexMu.RLock()
	defer e.indexMu.RUnlock()
	return e.catalogs
}
func (e *Engine) syncIndexes(ctx context.Context, dir string) {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Minute)
	defer cancel()
	if out, err := exec.CommandContext(ctx, e.python, "scripts/sync_catalogs.py", dir).CombinedOutput(); err != nil {
		log.Printf("partial index refresh: %v %.800s", err, out)
	}
	c, err := loadCatalogs(dir)
	if err != nil || len(c) == 0 {
		log.Printf("keeping existing catalogs: %v", err)
		return
	}
	e.indexMu.Lock()
	e.catalogs = c
	e.indexMu.Unlock()
	log.Printf("catalogs reloaded: %v", c.counts())
	if e.db != nil {
		if _, err := e.db.Exec("UPDATE snapshots SET until=0 WHERE until>?", e.db.now().Unix()); err != nil {
			log.Print(err)
		}
	}
}
func (e *Engine) syncLoop(ctx context.Context, dir string, interval time.Duration) {
	wait := interval
	for _, name := range catalogFiles {
		st, err := os.Stat(filepath.Join(dir, name+".jsonl"))
		if err != nil {
			wait = 0
			break
		}
		wait = min(wait, interval-time.Since(st.ModTime()))
	}
	if wait > 0 {
		e.refreshSystems(ctx)
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
			e.syncIndexes(ctx, dir)
			e.refreshSystems(ctx)
			wait = interval
		}
	}
}
