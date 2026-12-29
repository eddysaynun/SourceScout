package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"golang.org/x/net/html"
)

const defaultFeeds = "film:qukanmovie,film:Quark_Movies,film:vip115hot,film:yunpanxunlei,film:quark_res,film:tgsearchers7,book:BooksRealm,book:ypzyfx," +
	"film:kkwpzy,film:quarkfree,film:yunpanx,film:taoxgzy,film:wangpan_HD,film:Aliyun_4K_Movies,film:peccxinpd,film:XiangxiuNBB,film:ucquark,film:douerpan," +
	"film:gotopan,film:Q66Share,film:leoziyuan,film:netdisk_movies,film:yunpanuc,film:Channel_Shares_115," +
	"film:xx123pan,film:yp123pan,film:wp123zy,film:tianyifc,film:yunpan139,film:yunpan189,book:shareAliyun,book:xuexiziliaobaibaoku,book:jxwpzy,software:githubdaily,software:githubtrending,software:github_repos," +
	"paper:arxiv_cs,paper:LLMpapers,model:huggingface,model:MachineLearning_ru"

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

var telecomPath = regexp.MustCompile(`^(/t/[A-Za-z0-9_-]{3,128}/?)(?:[（(](?:访问码|提取码)[：:] *([0-9A-Za-z]{1,16})[)）])?$`)

func splitAccess(raw string) (string, string) {
	if !strings.Contains(raw, "cloud.189.cn/t/") {
		return raw, ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host != "cloud.189.cn" {
		return raw, ""
	}
	m := telecomPath.FindStringSubmatch(u.Path)
	if m == nil {
		return raw, ""
	}
	u.Path = m[1]
	u.RawPath = ""
	return u.String(), m[2]
}

var arxivLink = regexp.MustCompile(`^https://arxiv\.org/(?:abs|pdf)/([0-9]{4}\.[0-9]{4,5}(?:v[0-9]+)?)(?:\.pdf)?$`)

func officialPost(kind, title, raw string) Item {
	switch kind {
	case "software", "model":
		base := "https://github.com/"
		if kind == "model" {
			base = "https://huggingface.co/"
		}
		if !strings.HasPrefix(raw, base) {
			return Item{}
		}
		repo := strings.TrimSuffix(strings.TrimPrefix(raw, base), "/")
		org, _, _ := strings.Cut(repo, "/")
		if !pathID.MatchString(repo) || slices.Contains([]string{"blog", "spaces", "datasets", "papers", "docs", "collections", "orgs", "topics", "users", "settings", "marketplace", "trending"}, org) {
			return Item{}
		}
		if kind == "model" {
			return item(repo, base+repo, "model", "metadata")
		}
		return item(repo, base+repo, "catalog", "metadata")
	case "paper":
		if m := arxivLink.FindStringSubmatch(raw); m != nil {
			if title == "" {
				title = "arXiv " + m[1]
			}
			return item(strings.TrimSuffix(title, " (PDF)"), "https://arxiv.org/pdf/"+m[1], "pdf", "unchecked")
		}
	}
	return Item{}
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
			if f.kind == "paper" && len(line) <= 240 {
				title = strings.TrimSpace(noteURL.ReplaceAllString(line, ""))
			}
			if title == "" && f.kind != "software" && f.kind != "model" && f.kind != "paper" {
				continue
			}
			links = append(links, noteURL.FindAllString(msg, -1)...)
			// Some collections use a separate title followed by a link on the next line.
			titles := map[string]string{}
			if strings.Count(msg, "cloud.189.cn/t/") > 1 {
				var prev string
				for _, part := range strings.Split(msg, "\n") {
					if raw := noteURL.FindString(part); raw != "" {
						if prev != "" {
							key, _ := splitAccess(raw)
							titles[key] = prev
						}
						prev = ""
					} else if label := strings.TrimSpace(part); label != "" && label != "链接：" && label != "链接:" {
						prev = cleanTitle(label)
					}
				}
			}
			for _, raw := range links {
				raw, access := splitAccess(raw)
				typ := driveType(raw)
				link := checkURL(typ, raw)
				if !browserDrive(typ) && typ != "" {
					link = panLink(typ, raw, "")
				}
				if v := officialPost(f.kind, title, raw); v.URL != "" {
					v.Sources = []string{"tg:" + f.name}
					entry.items = append(entry.items, v)
					continue
				}
				if link == "" || title == "" {
					continue
				}
				label := title
				if titles[raw] != "" {
					label = titles[raw]
				}
				v := driveItem(label, link, typ)
				v.AccessCode = access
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
	var low int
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
		low = oldest
		if cursor == 0 || oldest <= cursor+1 || oldest == 1 {
			cursor, before = high, 0
			break
		}
		if before != 0 && oldest >= before {
			return errors.New("pagination stalled")
		}
		before = oldest
	}
	return s.ingest(f, merge(items), cursor, before, high, low, false)
}

func (s *store) ingest(f feed, items []Item, cursor, before, high, low int, historical bool) error {
	now := s.now().Unix()
	tx, err := s.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	budget := 3
	if historical {
		budget = 1
	}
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
			if historical {
				if err = rememberSources(tx, v); err != nil {
					return err
				}
				continue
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
		if len(check) < budget && targetID(v) != "" {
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
				if (slices.Contains(q.Channels, v.Type) || !validPanType(v.Type) && slices.Contains(q.Channels, "official")) && q.match(v.Title) {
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
	if historical {
		_, err = tx.Exec("UPDATE history SET oldest=?,pages=pages+1,links=links+?,finished=? WHERE kind=? AND name=?", low, len(items), low <= 1, f.kind, f.name)
	} else {
		if _, err = tx.Exec("INSERT OR IGNORE INTO history(kind,name,oldest) VALUES(?,?,?)", f.kind, f.name, low); err != nil {
			return err
		}
		_, err = tx.Exec(`INSERT OR REPLACE INTO feeds(kind,name,cursor,boundary,high,synced,links,queued) VALUES(?,?,?,?,?,?,?,?)`, f.kind, f.name, cursor, before, high, now, len(items), len(check))
	}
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

// Advance historical cursors independently of the latest-post watermark.
func (e *Engine) backfillPage(ctx context.Context, f feed, depth int) error {
	var low, pages, finished int
	err := e.db.QueryRow("SELECT oldest,pages,finished FROM history WHERE kind=? AND name=?", f.kind, f.name).Scan(&low, &pages, &finished)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil || low <= 1 || finished != 0 || pages >= depth {
		return err
	}
	posts, err := e.loadFeed(ctx, f, low)
	if err != nil {
		return err
	}
	end := posts[len(posts)-1].number
	if end >= low {
		return errors.New("no older posts returned")
	}
	var items []Item
	for _, p := range posts {
		if p.number < low {
			items = append(items, p.items...)
		}
	}
	return e.db.ingest(f, merge(items), 0, 0, 0, end, true)
}

func (e *Engine) collectLoop(ctx context.Context, feeds []feed, interval time.Duration, depth, batch int) {
	for ctx.Err() == nil {
		for page := 0; page <= min(batch, depth); page++ {
			work := make(chan feed, len(feeds))
			for _, f := range feeds {
				work <- f
			}
			close(work)
			var workers sync.WaitGroup
			for range min(3, len(feeds)) {
				workers.Go(func() {
					for f := range work {
						if ctx.Err() != nil {
							return
						}
						var err error
						if page == 0 {
							err = e.collect(ctx, f)
						} else {
							err = e.backfillPage(ctx, f, depth)
						}
						if err != nil {
							log.Printf("feed %s page %d: %v", f.name, page, err)
						}
						select {
						case <-ctx.Done():
							return
						case <-time.After(700 * time.Millisecond):
						}
					}
				})
			}
			workers.Wait()
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(interval):
		}
	}
}
