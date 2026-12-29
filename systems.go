package main

import (
	"context"
	"log"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

var systemPages = map[string]string{
	"Ubuntu":      "https://releases.ubuntu.com/",
	"Debian":      "https://www.debian.org/CD/torrent-cd/",
	"Arch Linux":  "https://archlinux.org/download/",
	"Fedora":      "https://fedoraproject.org/",
	"Windows 11":  "https://www.microsoft.com/software-download/windows11",
	"Windows 10":  "https://www.microsoft.com/software-download/windows10",
	"macOS":       "https://support.apple.com/en-us/102662",
	"Linux Mint":  "https://linuxmint.com/download.php",
	"openSUSE":    "https://get.opensuse.org/",
	"Rocky Linux": "https://rockylinux.org/download",
	"FreeBSD":     "https://www.freebsd.org/where/",
	"AlmaLinux":   "https://almalinux.org/get-almalinux/",
}

func systemFamily(q string) string {
	k := norm(q)
	switch k {
	case "win11", "windows":
		return "Windows 11"
	case "win10":
		return "Windows 10"
	case "arch":
		return "Arch Linux"
	}
	for family := range systemPages {
		if strings.HasPrefix(k, norm(family)) {
			return family
		}
	}
	return ""
}

var debTorrent = regexp.MustCompile(`href="(debian-([0-9.]+)-amd64-netinst\.iso\.torrent)"`)
var archTorrent = regexp.MustCompile(`href="(/releng/releases/([0-9.]+)/torrent/)"`)
var osVersion = regexp.MustCompile(`[0-9]+(?:\.[0-9]+)*`)

func (e *Engine) systems(ctx context.Context, q Query) ([]Item, error) {
	family := systemFamily(q.Q)
	page := systemPages[family]
	if page == "" {
		return nil, nil
	}
	var raw string
	ver := osVersion.FindString(q.Q)
	switch family {
	case "Ubuntu":
		if version.MatchString(q.Q) {
			return e.ubuntu(ctx, q)
		}
	case "Debian":
		const base = "https://cdimage.debian.org/debian-cd/current/amd64/bt-cd/"
		if err := e.read(ctx, base, nil, &raw); err != nil {
			return nil, err
		}
		if m := debTorrent.FindStringSubmatch(raw); m != nil && (ver == "" || strings.HasPrefix(m[2]+".", ver+".")) {
			return []Item{item(m[1], base+m[1], "torrent", "unchecked")}, nil
		}
	case "Arch Linux":
		if err := e.read(ctx, page, nil, &raw); err != nil {
			return nil, err
		}
		if m := archTorrent.FindStringSubmatch(raw); m != nil && (ver == "" || strings.HasPrefix(m[2]+".", ver+".")) {
			return []Item{item("Arch Linux "+m[2]+" x86_64.iso.torrent", "https://archlinux.org"+m[1], "torrent", "unchecked")}, nil
		}
	case "Fedora":
		var releases []struct{ Version, Arch, Link, Variant, Size, Sha256 string }
		if err := e.read(ctx, "https://fedoraproject.org/releases.json", nil, &releases); err != nil {
			return nil, err
		}
		variant := "Workstation"
		if strings.Contains(strings.ToLower(q.Q), "server") {
			variant = "Server"
		}
		var best int
		var result Item
		for _, v := range releases {
			n, err := strconv.Atoi(v.Version)
			if err != nil || n <= best || ver != "" && v.Version != ver || v.Arch != "x86_64" || v.Variant != variant || !strings.HasPrefix(v.Link, "https://download.fedoraproject.org/pub/fedora/linux/releases/") || !strings.HasSuffix(v.Link, ".iso") {
				continue
			}
			best = n
			result = item("Fedora "+v.Version+" "+variant+" x86_64.iso", v.Link, "iso", "metadata")
			result.SHA = cleanSHA(v.Sha256)
			result.SizeBytes, _ = strconv.ParseInt(v.Size, 10, 64)
		}
		if best > 0 {
			return []Item{result}, nil
		}
	}
	return []Item{item(family+" · 官方下载", page, "catalog", "metadata")}, nil
}

// Store only exact, curated release lookups. Return a copy since the search
// pipeline annotates rows with sources and verification evidence.
func (e *Engine) systemSearch(ctx context.Context, q Query) ([]Item, error) {
	if rows, ok := e.releases.Load(norm(q.Q)); ok {
		return slices.Clone(rows.([]Item)), nil
	}
	return e.systems(ctx, q)
}

func (e *Engine) refreshSystems(ctx context.Context) {
	for _, title := range []string{"Debian", "Arch Linux", "Fedora", "Fedora Server", "Ubuntu 24.04 desktop", "Ubuntu 24.04 server"} {
		if ctx.Err() != nil {
			return
		}
		q := Query{Kind: "software", Q: title}
		limit, cancel := context.WithTimeout(ctx, 18*time.Second)
		rows, err := e.systems(limit, q)
		cancel()
		if err != nil || len(rows) == 0 || rows[0].Type == "catalog" {
			continue
		}
		e.releases.Store(norm(title), rows)
		if e.db != nil {
			if err := e.db.stage(q, rows, nil); err != nil {
				log.Print("system precheck: ", err)
			}
		}
	}
}
