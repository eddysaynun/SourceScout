package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	_ "github.com/mattn/go-sqlite3"
)

type store struct {
	*sql.DB
	now  func() time.Time
	wake [2]chan struct{}
}

func openStore(path string) (*store, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	if err = os.MkdirAll(filepath.Dir(abs), 0700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(abs, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	f.Close()
	u := url.URL{Scheme: "file", Path: abs}
	db, err := sql.Open("sqlite3", u.String()+"?_journal_mode=WAL&_busy_timeout=5000&_txlock=immediate")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`
 CREATE TABLE IF NOT EXISTS interest(kind TEXT,term TEXT,title TEXT,at INTEGER);
 CREATE INDEX IF NOT EXISTS recent ON interest(at);
 CREATE TABLE IF NOT EXISTS history(kind TEXT,name TEXT,oldest INTEGER,pages INTEGER DEFAULT 0,finished INTEGER DEFAULT 0,links INTEGER DEFAULT 0,PRIMARY KEY(kind,name));
 CREATE TABLE IF NOT EXISTS feeds(kind TEXT,name TEXT,cursor INTEGER,boundary INTEGER,high INTEGER,synced INTEGER,links INTEGER,queued INTEGER,PRIMARY KEY(kind,name));
 CREATE TABLE IF NOT EXISTS discoveries(kind TEXT,id TEXT,target TEXT,seen INTEGER,PRIMARY KEY(kind,id));
 CREATE TABLE IF NOT EXISTS origins(target TEXT,source TEXT,PRIMARY KEY(target,source));
 CREATE TABLE IF NOT EXISTS resources(
 kind TEXT, id TEXT, channel TEXT, title TEXT, item BLOB, seen INTEGER,
 PRIMARY KEY(kind,id));
 CREATE INDEX IF NOT EXISTS lookup ON resources(kind,channel,seen DESC);
 CREATE TABLE IF NOT EXISTS snapshots(
 id TEXT PRIMARY KEY, result BLOB, until INTEGER, saved INTEGER);
 CREATE TABLE IF NOT EXISTS checks(
 id TEXT PRIMARY KEY, lane INTEGER, target BLOB, priority INTEGER,
 requested INTEGER, due INTEGER DEFAULT 0, lease INTEGER DEFAULT 0,
 checked INTEGER DEFAULT 0, evidence BLOB, failures INTEGER DEFAULT 0);
 CREATE INDEX IF NOT EXISTS todo ON checks(lane,due);
 `)
	if err != nil {
		db.Close()
		return nil, err
	}
	s := &store{db, time.Now, [2]chan struct{}{make(chan struct{}, 1), make(chan struct{}, 1)}}
	if err := s.backfill(); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func queryKey(q Query) string {
	q.Channels = slices.Clone(q.selectedChannels())
	slices.Sort(q.Channels)
	q.Channel = ""
	q.Async = false
	if len(q.Aliases) == 0 {
		q.Aliases = nil
	}
	b, _ := json.Marshal(q)
	return string(b)
}

func (s *store) snapshot(q Query, status bool) (Result, error) {
	var r Result
	var data []byte
	var until, saved int64
	err := s.QueryRow("SELECT result,until,saved FROM snapshots WHERE id=?", queryKey(q)).Scan(&data, &until, &saved)
	if err != nil {
		return r, err
	}
	if (!status && until <= s.now().Unix()) || saved <= s.now().Unix()-86400 {
		return r, sql.ErrNoRows
	}
	if err = json.Unmarshal(data, &r); err != nil {
		return r, err
	}
	r.Query = q
	r.Cached = true
	r.DiscoveryMS = 0
	return r, nil
}

// Use only resources actually discovered from public sources. Historical
// reference sets stay out of the local index, even when explicitly requested.
func (s *store) local(ctx context.Context, q Query) ([]Item, error) {
	types := q.panTypes()
	if q.Kind == "paper" && slices.Contains(q.selectedChannels(), "official") {
		types = append(types, "pdf")
	}
	if q.Kind == "software" && slices.Contains(q.selectedChannels(), "official") && systemFamily(q.Q) == "" {
		types = append(types, "catalog")
	}
	if q.Kind == "model" && slices.Contains(q.selectedChannels(), "official") {
		types = append(types, "model")
	}
	if len(types) == 0 {
		return nil, nil
	}
	args := []any{q.Kind}
	for _, t := range types {
		args = append(args, t)
	}
	where := "kind=? AND channel IN (?" + strings.Repeat(",?", len(types)-1) + ") AND (instr(title,?)>0"
	args = append(args, norm(q.Q))
	for _, a := range q.Aliases {
		where += " OR instr(title,?)>0"
		args = append(args, norm(a))
	}
	if q.Kind == "model" && slices.Contains(types, "model") && ollamaFamily(q.Q) != "" {
		where += " OR (channel='model' AND title LIKE ?)"
		args = append(args, norm(ollamaFamily(q.Q))+"%")
	}
	rows, err := s.QueryContext(ctx, "SELECT item FROM resources WHERE "+where+") ORDER BY seen DESC LIMIT 800", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Item
	for rows.Next() {
		var b []byte
		var v Item
		if err = rows.Scan(&b); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(b, &v); err != nil {
			return nil, err
		}
		if v.Type == "model" {
			org, _, full := strings.Cut(q.Q, "/")
			if full && !strings.HasPrefix(strings.ToLower(v.Title), strings.ToLower(org)+"/") && !strings.HasPrefix(v.Title, ollamaFamily(q.Q)+":") {
				continue
			}
		}
		v.LocalOnly = true
		out = append(out, v)
	}
	return out, rows.Err()
}

func (s *store) save(r Result) error {
	ranks := priorityOrder(r.Query, r.Items, s.scores())
	now := s.now().Unix()
	tx, err := s.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	add, err := tx.Prepare(`INSERT OR REPLACE INTO resources(kind,id,channel,title,item,seen) VALUES(?,?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer add.Close()
	for _, v := range r.Items {
		if v.LocalOnly {
			continue
		}
		v.Sources = slices.DeleteFunc(slices.Clone(v.Sources), func(name string) bool { return name == "local" || name == "reference" })
		if len(v.Sources) == 0 {
			continue
		}
		if err = rememberSources(tx, v); err != nil {
			return err
		}
		id, _ := driveIdentity(v)
		b, _ := json.Marshal(v)
		if _, err = add.Exec(r.Query.Kind, id, v.Type, norm(v.Title), b, now); err != nil {
			return err
		}
	}
	ttl := int64(1800)
	if len(r.Items) == 0 {
		ttl = 120
	}
	for _, p := range r.Stats {
		if p.Error != "" {
			ttl = min(ttl, 120)
		}
	}
	b, err := json.Marshal(r)
	if err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM snapshots WHERE saved<?", now-86400); err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT OR REPLACE INTO snapshots VALUES(?,?,?,?)", queryKey(r.Query), b, now+ttl, now); err != nil {
		return err
	}
	if r.Query.Verify {
		if err = enqueue(tx, r.Items, now, ranks, 0); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	if r.Query.Verify {
		s.signal()
	}
	return nil
}

const (
	browserLane = iota
	httpLane
)

func targetID(v Item) string {
	if browserDrive(v.Type) {
		return checkURL(v.Type, v.URL)
	}
	if v.Type == "model" || v.State == "unchecked" {
		id := v.Type + "|" + v.URL
		if v.Type == "reading" {
			id += "|" + v.Title
		}
		return id
	}
	return ""
}

// The same sanitized target has one durable queue row across queries.
// The first 32 diverse drive candidates get priority, the rest drain in order.
func enqueue(tx *sql.Tx, items []Item, now int64, priorities map[int]int, offset int) error {
	stmt, err := tx.Prepare(`INSERT INTO checks(id,lane,target,priority,requested) VALUES(?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET requested=excluded.requested,
 priority=CASE WHEN checks.due=0 THEN min(checks.priority,excluded.priority) ELSE excluded.priority END`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for i, v := range items {
		id := targetID(v)
		if id == "" {
			continue
		}
		lane := httpLane
		priority := i
		if browserDrive(v.Type) {
			lane = browserLane
			v.URL = id
			priority = 32 + i
			if p, ok := priorities[i]; ok {
				priority = p
			}
		}
		b, _ := json.Marshal(Item{Title: v.Title, URL: v.URL, Type: v.Type})
		if _, err = stmt.Exec(id, lane, b, priority+offset, now); err != nil {
			return err
		}
	}
	return nil
}

// Never cache the query-specific classification or mirror ranking.
func (s *store) apply(r *Result) error {
	now := s.now().Unix()
	stmt, err := s.Prepare("SELECT checked,due,evidence FROM checks WHERE id=?")
	if err != nil {
		return err
	}
	defer stmt.Close()
	r.Pending = 0
	for i, v := range r.Items {
		id := targetID(v)
		if id == "" {
			if browserDrive(v.Type) {
				r.Items[i].Check = Check{State: "unknown", Reason: "unsupported share URL"}
			}
			continue
		}
		var at, due int64
		var raw []byte
		err = stmt.QueryRow(id).Scan(&at, &due, &raw)
		if err != nil && err != sql.ErrNoRows {
			return err
		}
		if due <= now || at == 0 {
			r.Items[i].Check = Check{State: "unchecked", Reason: "queued"}
			r.Items[i].CheckedAt, r.Items[i].ExpiresAt = 0, 0
			r.Pending++
			continue
		}
		var c Check
		if err = json.Unmarshal(raw, &c); err != nil {
			return err
		}
		r.Items[i].Check = classify(r.Query, c)
		r.Items[i].CheckedAt = at
		r.Items[i].ExpiresAt = due
	}
	return nil
}

const activeSeconds = 48 * 60 * 60

type task struct {
	id       string
	v        Item
	failures int
	lease    int64
}

func (s *store) take(lane, limit int) ([]task, error) {
	return s.claim(lane, limit, false)
}
func (s *store) claim(lane, limit int, urgent bool) ([]task, error) {
	now := s.now().Unix()
	tx, err := s.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := tx.Query(`SELECT id,target,failures FROM checks
 WHERE lane=? AND due<=? AND lease<=? AND (checked=0 OR requested>?)
 AND (NOT ? OR (priority<2 AND requested>=?))
 ORDER BY CASE WHEN priority<2 AND requested>=? THEN priority ELSE 2 END,
 priority,requested DESC,id LIMIT ?`, lane, now, now, now-activeSeconds, urgent, now-45, now-45, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var batch []task
	for rows.Next() {
		var j task
		var raw []byte
		if err = rows.Scan(&j.id, &raw, &j.failures); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(raw, &j.v); err != nil {
			return nil, err
		}
		j.lease = now + 180
		batch = append(batch, j)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	for _, j := range batch {
		if _, err = tx.Exec("UPDATE checks SET lease=? WHERE id=?", j.lease, j.id); err != nil {
			return nil, err
		}
	}
	return batch, tx.Commit()
}

func (s *store) finish(j task, c Check) error {
	now := s.now().Unix()
	ttl := 12 * time.Hour
	failures := 0
	switch c.State {
	case "unknown", "metadata", "":
		if c.State == "" {
			c.State = "unknown"
		}
		failures = min(5, j.failures+1)
		ttl = (30 * time.Minute) << (failures - 1)
	case "locked", "blocked":
		ttl = 6 * time.Hour
	case "expired", "missing":
		ttl = 24 * time.Hour
	}
	raw, err := json.Marshal(c)
	if err != nil {
		return err
	}
	_, err = s.Exec(`UPDATE checks SET evidence=?,checked=?,due=?,failures=?,lease=0
 WHERE id=? AND lease=?`, raw, now, now+int64(ttl.Seconds()), failures, j.id, j.lease)
	return err
}

func (s *store) counts() (map[string]int, error) {
	now := s.now().Unix()
	var total, due, fresh, feeds, pages, discoveries int
	err := s.QueryRow(`SELECT (SELECT count(*) FROM resources),(SELECT count(*) FROM feeds),(SELECT coalesce(sum(pages),0) FROM history),(SELECT count(*) FROM discoveries),
 count(*) FILTER(WHERE due<=? AND (checked=0 OR requested>?)),
 count(*) FILTER(WHERE due>?) FROM checks`, now, now-activeSeconds, now).Scan(&total, &feeds, &pages, &discoveries, &due, &fresh)
	if err != nil {
		return nil, fmt.Errorf("count: %w", err)
	}
	return map[string]int{"resources": total, "synced_feeds": feeds, "history_pages": pages, "discoveries": discoveries, "pending": due, "fresh": fresh}, nil
}

// The web client gets a snapshot immediately. Legacy synchronous clients
// wait only for the original diverse sample, while all other work continues.
func (e *Engine) cachedResult(ctx context.Context, r Result, start time.Time, emit emitEvent) Result {
	if r.Cached {
		for _, st := range r.Stats {
			emit("source", map[string]any{"stat": st, "items": []Item{}})
		}
	}
	if r.Query.Verify && r.Query.Async {
		if err := e.db.apply(&r); err != nil {
			log.Print("read checks: ", err)
		}
	} else if r.Query.Verify {
		e.readChecks(ctx, &r, emit)
	}
	rank(&r)
	r.MS = time.Since(start).Milliseconds()
	return r
}

func (e *Engine) readChecks(ctx context.Context, r *Result, emit emitEvent) {
	wait := map[int]bool{}
	for i, n := range priorityOrder(r.Query, r.Items, e.db.scores()) {
		if n < 32 {
			wait[i] = true
		}
	}
	for i, v := range r.Items {
		if !browserDrive(v.Type) && targetID(v) != "" {
			wait[i] = true
		}
	}
	base := slices.Clone(r.Items)
	sent := map[int]bool{}
	deadline := time.Now().Add(96 * time.Second)
	for {
		copy(r.Items, base)
		if err := e.db.apply(r); err != nil {
			log.Print("load checks: ", err)
			break
		}
		stop := ctx.Err() != nil || time.Now().After(deadline)
		for i, v := range r.Items {
			if v.State != "unchecked" {
				delete(wait, i)
			}
		}
		stop = stop || len(wait) == 0
		for i, v := range r.Items {
			if !sent[i] && (stop || v.State != "unchecked") {
				emit("checked", v)
				sent[i] = true
			}
		}
		if stop {
			break
		}
		select {
		case <-ctx.Done():
		case <-time.After(500 * time.Millisecond):
		}
	}
}

// The UI can search stored shares even when the live PanSou adapter is off.
func (s *store) addLocalChannels(channels map[string][]string) error {
	rows, err := s.Query("SELECT DISTINCT kind,channel FROM resources ORDER BY kind,channel")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var kind, channel string
		if err = rows.Scan(&kind, &channel); err != nil {
			return err
		}
		if validPanType(channel) && !slices.Contains(channels[kind], channel) {
			channels[kind] = append(channels[kind], channel)
		}
	}
	return rows.Err()
}
