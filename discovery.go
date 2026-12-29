package main

import (
	"encoding/json"
	"log"
	"net/http"
	"strings"
)

type suggestion struct {
	Kind    string `json:"kind"`
	Title   string `json:"title"`
	Channel string `json:"channel,omitempty"`
	Count   int    `json:"count,omitempty"`
}
type discovery struct {
	Trending        []suggestion        `json:"trending"`
	Ready           []suggestion        `json:"ready"`
	CatalogChannels map[string][]string `json:"catalog_channels"`
}

func (s *store) recordSearch(q Query) error {
	title := strings.Join(strings.Fields(q.Q), " ")
	key := strings.ToLower(title)
	if q.IncludeKnown || len([]rune(title)) > 80 || strings.ContainsAny(key, "?&=#\\") || strings.Contains(key, "://") || strings.Contains(key, "提取码") {
		return nil
	}
	now := s.now().Unix()
	if _, err := s.Exec("DELETE FROM interest WHERE at<=?", now-7*86400); err != nil {
		return err
	}
	_, err := s.Exec("INSERT INTO interest(kind,term,title,at) VALUES(?,?,?,?)", q.Kind, key, title, now)
	return err
}

func (s *store) discover() (discovery, error) {
	d := discovery{Trending: []suggestion{}, Ready: []suggestion{}}
	now := s.now().Unix()
	rows, err := s.Query(`SELECT kind,title,count(*),max(at) FROM interest WHERE at>? GROUP BY kind,term ORDER BY count(*) DESC,max(at) DESC,term LIMIT 10`, now-7*86400)
	if err != nil {
		return d, err
	}
	defer rows.Close()
	for rows.Next() {
		var v suggestion
		var last int64
		if err = rows.Scan(&v.Kind, &v.Title, &v.Count, &last); err != nil {
			return d, err
		}
		d.Trending = append(d.Trending, v)
	}
	if err = rows.Err(); err != nil {
		return d, err
	}
	rows.Close()
	hits, err := s.Query(`SELECT d.kind,r.item,c.evidence FROM discoveries d
 JOIN resources r USING(kind,id) JOIN checks c ON c.id=d.target
 WHERE c.due>? AND d.seen>? ORDER BY d.seen DESC LIMIT 160`, now, now-7*86400)
	if err != nil {
		return d, err
	}
	defer hits.Close()
	seen := map[string]bool{}
	for hits.Next() {
		var v Item
		var c Check
		var kind string
		var raw, b []byte
		if err = hits.Scan(&kind, &raw, &b); err != nil {
			return d, err
		}
		if json.Unmarshal(raw, &v) != nil || json.Unmarshal(b, &c) != nil {
			continue
		}
		key := kind + ":" + norm(v.Title)
		if seen[key] || len([]rune(v.Title)) > 36 || !verifiedDiscovery(kind, v, c) {
			continue
		}
		seen[key] = true
		channel := v.Type
		if !validPanType(channel) {
			channel = "official"
		}
		d.Ready = append(d.Ready, suggestion{Kind: kind, Title: v.Title, Channel: channel})
	}
	return d, hits.Err()
}

func (e *Engine) catalogChannels(indexes catalogs) map[string][]string {
	channels := indexes.channels()
	if e.db != nil && e.pan == "" {
		if err := e.db.addLocalChannels(channels); err != nil {
			log.Print(err)
		}
	}
	return channels
}

func (e *Engine) home(w http.ResponseWriter, r *http.Request) {
	if e.db == nil {
		respond(w, discovery{CatalogChannels: e.catalogChannels(e.currentCatalogs())})
		return
	}
	if r.Method == "DELETE" {
		if r.Header.Get("X-SourceScout") != "web" {
			http.Error(w, "missing UI header", 400)
			return
		}
		if _, err := e.db.Exec("DELETE FROM interest"); err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
	}
	d, err := e.db.discover()
	if err != nil {
		log.Print(err)
		http.Error(w, "database unavailable", 503)
		return
	}
	d.CatalogChannels = e.catalogChannels(e.currentCatalogs())
	respond(w, d)
}

func verifiedDiscovery(kind string, v Item, c Check) bool {
	switch classify(Query{Kind: kind, Q: v.Title}, c).State {
	case "file_match", "manifest", "bytes":
		return true
	}
	return false
}
