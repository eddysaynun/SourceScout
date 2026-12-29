package main

import (
	"database/sql"
	"encoding/json"
	"log"
	"slices"
	"sort"
	"strings"
)

type quality struct {
	Samples  int `json:"samples"`
	Listings int `json:"listings"`
	Score    int `json:"score"`
}

func origins(v Item) []string {
	var out []string
	for _, o := range v.Sources {
		if o != "local" && o != "reference" && !strings.HasPrefix(o, "pan:") {
			out = append(out, o)
		}
	}
	return out
}

func rememberSources(tx *sql.Tx, v Item) error {
	if !browserDrive(v.Type) {
		return nil
	}
	id := targetID(v)
	if id == "" {
		return nil
	}
	for _, src := range origins(v) {
		if _, err := tx.Exec("INSERT OR IGNORE INTO origins(target,source) VALUES(?,?)", id, src); err != nil {
			return err
		}
	}
	return nil
}

func (s *store) backfill() error {
	tx, err := s.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var n int
	if err = tx.QueryRow("SELECT count(*) FROM origins").Scan(&n); err != nil || n > 0 {
		return err
	}
	rows, err := tx.Query("SELECT item FROM resources")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var b []byte
		var v Item
		if err = rows.Scan(&b); err != nil {
			return err
		}
		if err = json.Unmarshal(b, &v); err != nil {
			return err
		}
		if err = rememberSources(tx, v); err != nil {
			return err
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	rows.Close()
	return tx.Commit()
}

// Each distinct (source, target) contributes its most recent observation.
// Give partial credit for visible folders and shrink small samples to 50.
func (s *store) scores() map[string]quality {
	out := map[string]quality{}
	rows, err := s.Query(`WITH obs AS (
 SELECT o.source AS src,json_extract(cast(c.evidence as text),'$.state') AS state
 FROM origins o JOIN checks c ON c.id=o.target WHERE c.checked>?)
 SELECT src,count(*),sum(state='listed'),
 round(100.0*(2+sum(CASE state WHEN 'listed' THEN 1 WHEN 'share_open' THEN 0.5 ELSE 0 END))/(4+count(*))) FROM obs GROUP BY src`, s.now().Unix()-30*86400)
	if err != nil {
		log.Print("source quality: ", err)
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var src string
		var v quality
		if err = rows.Scan(&src, &v.Samples, &v.Listings, &v.Score); err != nil {
			log.Print(err)
			continue
		}
		out[src] = v
	}
	return out
}

func priorityOrder(q Query, items []Item, scores map[string]quality) map[int]int {
	type choice struct {
		index, score int
		origin       string
	}
	var pool []choice
	for i, v := range items {
		if !browserDrive(v.Type) || targetID(v) == "" {
			continue
		}
		srcs := origins(v)
		best, origin := -1, ""
		for _, src := range srcs {
			n := 50
			if s, ok := scores[src]; ok {
				n = s.Score
			}
			if n > best {
				best, origin = n, src
			}
		}
		if best < 0 {
			best = 50
		}
		score := best + min(24, max(0, len(srcs)-1)*12)
		if q.exact(v.Title) {
			score += 9
		} else if q.match(v.Title) {
			score += 6
		}
		if v.Type == "quark" || v.Type == "uc" {
			score += 6
		}
		if strings.Contains(v.Title, "合集") {
			score -= 5
		}
		pool = append(pool, choice{i, score, origin})
	}
	sort.SliceStable(pool, func(i, j int) bool { return pool[i].score > pool[j].score })
	used := map[string]int{}
	drives := map[string]int{}
	ranks := map[int]int{}
	// A diverse first wave limits exposure to one publisher's outages.
	for rank := 0; rank < 32 && len(pool) > 0; rank++ {
		top, best := 0, -10000
		for i, c := range pool {
			n := c.score - 18*used[c.origin] - 8*drives[items[c.index].Type]
			if n > best {
				top, best = i, n
			}
		}
		c := pool[top]
		used[c.origin]++
		drives[items[c.index].Type]++
		ranks[c.index] = rank
		pool = append(pool[:top], pool[top+1:]...)
	}
	for i, c := range pool {
		ranks[c.index] = 32 + i
	}
	return ranks
}

func (s *store) stage(q Query, items []Item, scores map[string]quality) error {
	ranks := priorityOrder(q, items, scores)
	var first []Item
	for i, v := range items {
		if browserDrive(v.Type) {
			if n, ok := ranks[i]; !ok || n >= 2 {
				continue
			}
		} else if targetID(v) == "" {
			continue
		}
		first = append(first, v)
	}
	if len(first) == 0 {
		return nil
	}
	tx, err := s.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = enqueue(tx, first, s.now().Unix(), priorityOrder(q, first, scores), 0); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.signal()
	return nil
}

func (s *store) signal() {
	for _, c := range s.wake {
		select {
		case c <- struct{}{}:
		default:
		}
	}
}

// Send evidence as soon as it appears, including while a slower provider
// is still in flight. The final merge retains the original raw candidates.
func (s *store) preview(q Query, items []Item, seen map[string]bool, emit emitEvent) {
	r := Result{Query: q, Items: slices.Clone(items)}
	if err := s.apply(&r); err != nil {
		return
	}
	for _, v := range r.Items {
		if v.CheckedAt > 0 && !seen[v.URL] {
			emit("checked", v)
			seen[v.URL] = true
		}
	}
}
