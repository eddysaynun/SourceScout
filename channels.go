package main

import (
	"net/url"
	"regexp"
	"slices"
	"strings"
)

// Only expose share URLs from the corresponding service. These links never
// enter the HTTP file probe. Non-HTTP protocols are copy-only in the UI.
var shareHosts = map[string][]string{
	"baidu":  {"pan.baidu.com", "yun.baidu.com"},
	"aliyun": {"www.alipan.com", "alipan.com", "www.aliyundrive.com", "aliyundrive.com"},
	"xunlei": {"pan.xunlei.com"},
	"115":    {"115.com", "115cdn.com", "anxia.com"},
	"123":    {"www.123pan.com", "123pan.com", "www.123pan.cn", "www.123684.com", "www.123865.com", "www.123912.com", "www.123pan.net"},
	"uc":     {"drive.uc.cn"},
	"tianyi": {"cloud.189.cn"},
	"mobile": {"caiyun.139.com", "yun.139.com", "pan.139.com"},
	"pikpak": {"mypikpak.com", "www.mypikpak.com"},
}

func validPanType(name string) bool {
	return name == "quark" || name == "magnet" || name == "ed2k" || shareHosts[name] != nil
}

var infoHash = regexp.MustCompile(`(?i)^urn:btih:([a-f0-9]{40}|[a-z2-7]{32})$`)
var ed2kFile = regexp.MustCompile(`(?i)^ed2k://\|file\|[^|\r\n]+\|[0-9]+\|[a-f0-9]{32}\|/$`)
var passcode = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,32}$`)

func panLink(typ, raw, password string) string {
	if len(raw) > 8192 || strings.ContainsAny(raw, "\r\n\t") {
		return ""
	}
	switch typ {
	case "quark":
		if m := share.FindStringSubmatch(raw); m != nil {
			return quark + m[1]
		}
		return ""
	case "magnet":
		if query, ok := strings.CutPrefix(raw, "magnet:?"); ok {
			params, err := url.ParseQuery(query)
			if err == nil && infoHash.MatchString(params.Get("xt")) {
				return raw
			}
		}
		return ""
	case "ed2k":
		if ed2kFile.MatchString(raw) {
			return raw
		}
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || !slices.Contains(shareHosts[typ], strings.ToLower(u.Host)) || len(u.Path) < 2 {
		return ""
	}
	u.Scheme = "https"
	u.Host = strings.ToLower(u.Host)
	if passcode.MatchString(password) {
		key := ""
		switch typ {
		case "115":
			key = "password"
		case "baidu", "xunlei":
			key = "pwd"
		}
		if key != "" && !u.Query().Has(key) {
			params := u.Query()
			params.Set(key, password)
			u.RawQuery = params.Encode()
		}
	}
	return u.String()
}

// Browser checks only visit known public share routes. Do not forward arbitrary
// parameters (including redirects) from the index to a browser.
var sharePath = regexp.MustCompile(`^/s/[A-Za-z0-9_-]{3,128}/?$`)

func browserDrive(typ string) bool {
	switch typ {
	case "quark", "baidu", "aliyun", "xunlei", "115", "uc":
		return true
	}
	return false
}

func checkURL(typ, raw string) string {
	if !browserDrive(typ) {
		return ""
	}
	u, err := url.Parse(panLink(typ, raw, ""))
	if err != nil || u.Host == "" || !sharePath.MatchString(u.Path) {
		return ""
	}
	key := "pwd"
	if typ == "115" {
		key = "password"
	}
	params := u.Query()
	u.RawQuery, u.Fragment, u.RawPath = "", "", ""
	if code := params.Get(key); typ != "quark" && passcode.MatchString(code) {
		u.RawQuery = key + "=" + code
	}
	return u.String()
}
