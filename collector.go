package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"golang.org/x/net/html"
)

const defaultFeeds = "film:qukanmovie,film:Quark_Movies,film:vip115hot,film:yunpanxunlei,film:quark_res,film:tgsearchers7,book:BooksRealm,book:ypzyfx"

var channelName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z_0-9]{3,31}$`)

type feed struct{ kind, name string }

func parseFeeds(config string) ([]feed, error) {
	var feeds []feed
	if config == "" {
		return nil, nil
	}
	for _, part := range strings.Split(config, ",") {
		kind, name, _ := strings.Cut(strings.TrimSpace(part), ":")
		if _, ok := exts[kind]; !ok || !channelName.MatchString(name) {
			return nil, errors.New("expected feeds like film:ExampleChannel")
		}
		f := feed{kind, name}
		if !slices.Contains(feeds, f) {
			feeds = append(feeds, f)
		}
	}
	return feeds, nil
}

type postEntry struct {
	number int
	items  []Item
}

func attr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if a.Key == key {
			return a.Val
		}
	}
	return ""
}

var leading = regexp.MustCompile(`^(?:资源名称|名称|片名|标题|书名)[：: ]+`)
var trailing = regexp.MustCompile(`(?i)(?:[（(\[]?(?:19|20)\d\d[)）\]]|\s+(?:4K|1080[Pp]|2160[Pp]|S\d\dE\d+|WEB-DL)|更新至|提取码|访问码).*$`)

func cleanTitle(title string) string {
	title = strings.TrimSpace(noteURL.ReplaceAllString(title, ""))
	title = strings.TrimLeftFunc(title, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '《' && r != '【' })
	title = leading.ReplaceAllString(title, "")
	if strings.HasPrefix(title, "《") {
		if end := strings.Index(title, "》"); end > 0 {
			title = title[:end]
		}
	}
	if i := strings.Index(title, " ["); i > 0 {
		title = title[:i]
	}
	if i := strings.Index(title, " ("); i > 0 {
		title = title[:i]
	}
	title = strings.Trim(trailing.ReplaceAllString(title, ""), " 　《》[]|·-")
	if len([]rune(norm(title))) < 2 || len(title) > 210 || strings.ContainsAny(title, "\r\n") || strings.Contains(title, "广告") {
		return ""
	}
	return title
}
func parsePosts(reader io.Reader, f feed) ([]postEntry, error) {
	root, err := html.Parse(reader)
	if err != nil {
		return nil, err
	}
	var posts []postEntry
	for n := range root.Descendants() {
		name, id, ok := strings.Cut(attr(n, "data-post"), "/")
		if !ok || !strings.EqualFold(name, f.name) {
			continue
		}
		num, err := strconv.Atoi(id)
		if err != nil || num < 1 {
			continue
		}
		entry := postEntry{number: num}
		for d := range n.Descendants() {
			if !slices.Contains(strings.Fields(attr(d, "class")), "tgme_widget_message_text") {
				continue
			}
			var text strings.Builder
			var links []string
			for v := range d.Descendants() {
				if v.Type == html.TextNode {
					text.WriteString(v.Data)
				}
				if v.Type == html.ElementNode && v.Data == "br" {
					text.WriteByte('\n')
				}
				if v.Type == html.ElementNode && v.Data == "a" {
					links = append(links, attr(v, "href"))
				}
			}
			msg := strings.TrimSpace(text.String())
			line, _, _ := strings.Cut(msg, "\n")
			title := cleanTitle(line)
			if title == "" {
				continue
			}
			links = append(links, noteURL.FindAllString(msg, -1)...)
			for _, raw := range links {
				typ := driveType(raw)
				link := checkURL(typ, raw)
				if link == "" {
					continue
				}
				v := driveItem(title, link, typ)
				v.Sources = []string{"tg:" + f.name}
				entry.items = append(entry.items, v)
			}
		}
		entry.items = merge(entry.items)
		posts = append(posts, entry)
	}
	if len(posts) == 0 {
		return nil, errors.New("no public posts")
	}
	sort.Slice(posts, func(i, j int) bool { return posts[i].number > posts[j].number })
	return posts, nil
}

func (e *Engine) loadFeed(ctx context.Context, f feed, before int) ([]postEntry, error) {
	address := "https://t.me/s/" + f.name
	if before > 0 {
		address += "?before=" + strconv.Itoa(before)
	}
	req, err := http.NewRequestWithContext(ctx, "GET", address, nil)
	if err != nil {
		return nil, err
	}
	cl := *e.client
	cl.CheckRedirect = func(req *http.Request, via []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := cl.Do(req)
	if ctx.Err() == nil && (err != nil || resp.StatusCode == 502 || resp.StatusCode == 503 || resp.StatusCode == 504) {
		if resp != nil {
			resp.Body.Close()
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(2 * time.Second):
		}
		resp, err = cl.Do(req.Clone(ctx))
	}
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, upstreamStatus(resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil || len(b) == 4<<20 {
		return nil, errors.New("incomplete public page")
	}
	return parsePosts(strings.NewReader(string(b)), f)
}

// A first sync starts with the latest page. For larger gaps page backwards
// until the previous watermark is reached, resuming from before on next run.
func (e *Engine) collect(ctx context.Context, f feed) error {
	s := e.db
	var cursor, before, high int
	err := s.QueryRow("SELECT cursor,boundary,high FROM feeds WHERE name=? AND kind=?", f.name, f.kind).Scan(&cursor, &before, &high)
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	var items []Item
	for range 3 {
		posts, err := e.loadFeed(ctx, f, before)
		if err != nil {
			return err
		}
		high = max(high, posts[0].number)
		for _, p := range posts {
			if p.number > cursor {
				items = append(items, p.items...)
			}
		}
		oldest := posts[len(posts)-1].number
		if cursor == 0 || oldest <= cursor+1 || oldest == 1 {
			cursor, before = high, 0
			break
		}
		if before != 0 && oldest >= before {
			return errors.New("pagination stalled")
		}
		before = oldest
	}
	return s.ingest(f, merge(items), cursor, before, high)
}

func (s *store) ingest(f feed, items []Item, cursor, before, high int) error {
	now := s.now().Unix()
	tx, err := s.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var check []Item
	for _, v := range items {
		id, _ := driveIdentity(v)
		var old []byte
		err = tx.QueryRow("SELECT item FROM resources WHERE kind=? AND id=?", f.kind, id).Scan(&old)
		if err == nil {
			var prev Item
			if err = json.Unmarshal(old, &prev); err != nil {
				return err
			}
			v = merge([]Item{v, prev})[0]
		} else if err != sql.ErrNoRows {
			return err
		}
		b, _ := json.Marshal(v)
		if _, err = tx.Exec("INSERT OR REPLACE INTO resources(kind,id,channel,title,item,seen) VALUES(?,?,?,?,?,?)", f.kind, id, v.Type, norm(v.Title), b, now); err != nil {
			return err
		}
		if err = rememberSources(tx, v); err != nil {
			return err
		}
		if _, err = tx.Exec("INSERT OR REPLACE INTO discoveries(kind,id,target,seen) VALUES(?,?,?,?)", f.kind, id, targetID(v), now); err != nil {
			return err
		}
		if len(check) < 3 {
			var count int
			if err = tx.QueryRow("SELECT count(*) FROM checks WHERE id=?", targetID(v)).Scan(&count); err != nil {
				return err
			}
			if count == 0 {
				check = append(check, v)
			}
		}
	}
	if len(items) > 0 {
		// Only invalidate searches which can find one of these titles.
		rows, err := tx.Query("SELECT id FROM snapshots WHERE until>?", now)
		if err != nil {
			return err
		}
		var stale []string
		for rows.Next() {
			var key string
			var q Query
			if err = rows.Scan(&key); err != nil {
				rows.Close()
				return err
			}
			if json.Unmarshal([]byte(key), &q) != nil || q.Kind != f.kind {
				continue
			}
			for _, v := range items {
				if slices.Contains(q.Channels, v.Type) && q.match(v.Title) {
					stale = append(stale, key)
					break
				}
			}
		}
		rows.Close()
		if err = rows.Err(); err != nil {
			return err
		}
		for _, key := range stale {
			if _, err = tx.Exec("UPDATE snapshots SET until=0 WHERE id=?", key); err != nil {
				return err
			}
		}
	}
	if err = enqueue(tx, check, now, nil, 8); err != nil {
		return err
	}
	_, err = tx.Exec(`INSERT OR REPLACE INTO feeds(kind,name,cursor,boundary,high,synced,links,queued) VALUES(?,?,?,?,?,?,?,?)`, f.kind, f.name, cursor, before, high, now, len(items), len(check))
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	if len(check) > 0 {
		s.signal()
	}
	return nil
}

func (e *Engine) collectLoop(ctx context.Context, feeds []feed, interval time.Duration) {
	for ctx.Err() == nil {
		for _, f := range feeds {
			if err := e.collect(ctx, f); err != nil {
				log.Printf("feed %s: %v", f.name, err)
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Second):
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(interval):
		}
	}
}
