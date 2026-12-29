package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

func main() {
	port := flag.Int("port", 18770, "loopback port")
	pan := flag.String("pansou", os.Getenv("PANSOU_URL"), "optional trusted PanSou endpoint")
	known := flag.String("reference", "", "optional known Quark links JSON")
	python := flag.String("python", "python3", "Playwright Python executable")
	index := flag.String("catalogs", ".catalogs", "local share index directory, empty disables")
	dbPath := flag.String("db", ".data/sourcescout.sqlite", "local SQLite database, empty disables")
	channels := flag.String("feeds", defaultFeeds, "public Telegram channels, empty disables")
	feedInterval := flag.Duration("feed-interval", 30*time.Minute, "minimum time between public channel syncs")
	flag.Parse()
	feeds, err := parseFeeds(*channels)
	if err != nil {
		log.Fatal(err)
	}
	if *feedInterval < time.Minute {
		log.Fatal("feed interval must be at least a minute")
	}
	e := &Engine{client: &http.Client{Timeout: 16 * time.Second}, pan: strings.TrimRight(*pan, "/"), browser: make(chan struct{}, 1), slots: make(chan struct{}, 8), python: *python}
	catalogs, err := loadCatalogs(*index)
	if err != nil {
		log.Printf("catalogs: %v", err)
	}
	e.catalogs = catalogs
	if *known != "" {
		b, err := os.ReadFile(*known)
		if err != nil {
			log.Fatal(err)
		}
		var docs []struct {
			Title string
			IDs   []string
		}
		if err = json.Unmarshal(b, &docs); err != nil {
			log.Fatal(err)
		}
		for _, doc := range docs {
			for _, id := range doc.IDs {
				m := share.FindStringSubmatch(quark + id)
				if m == nil || m[1] != id {
					log.Fatal("invalid share ID")
				}
				e.known = append(e.known, item(doc.Title, quark+id, "quark", "unchecked"))
			}
		}
	}
	if *dbPath != "" {
		e.db, err = openStore(*dbPath)
		if err != nil {
			log.Fatal(err)
		}
		go e.runWorker(context.Background(), browserLane)
		go e.runWorker(context.Background(), httpLane)
		if len(feeds) > 0 {
			go e.collectLoop(context.Background(), feeds, *feedInterval)
		}
	}
	srv := &http.Server{Addr: fmt.Sprintf("127.0.0.1:%d", *port), Handler: e.routes(), ReadHeaderTimeout: 4 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 150 * time.Second, IdleTimeout: 45 * time.Second}
	log.Print("listening on ", srv.Addr)
	log.Fatal(srv.ListenAndServe())
}
