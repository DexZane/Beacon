package api

import (
	"encoding/xml"
	"fmt"
	"net/http"
	"strings"
	"time"
)

type rssFeed struct {
	XMLName xml.Name   `xml:"rss"`
	Version string     `xml:"version,attr"`
	Channel rssChannel `xml:"channel"`
}

type rssChannel struct {
	Title       string    `xml:"title"`
	Link        string    `xml:"link"`
	Description string    `xml:"description"`
	PubDate     string    `xml:"pubDate"`
	Items       []rssItem `xml:"item"`
}

type rssItem struct {
	Title       string `xml:"title"`
	Link        string `xml:"link"`
	Description string `xml:"description"`
	GUID        string `xml:"guid"`
	PubDate     string `xml:"pubDate"`
}

func (s *Server) handleIncidentsRSS(w http.ResponseWriter, r *http.Request) {
	site, err := s.core.GetSettings()
	if err != nil {
		http.Error(w, "failed to load site settings", http.StatusInternalServerError)
		return
	}
	incidents, err := s.core.ListIncidents(50)
	if err != nil {
		http.Error(w, "failed to load incidents", http.StatusInternalServerError)
		return
	}

	scheme := "http"
	if s.isHTTPSRequest(r) {
		scheme = "https"
	}
	baseURL := fmt.Sprintf("%s://%s", scheme, r.Host)
	siteTitle := strings.TrimSpace(site.SiteName)
	if siteTitle == "" {
		siteTitle = "Beacon"
	}

	items := make([]rssItem, 0, len(incidents))
	for _, inc := range incidents {
		ts := inc.UpdatedAt
		if ts == 0 {
			ts = inc.CreatedAt
		}
		pub := time.Unix(ts, 0).UTC().Format(time.RFC1123Z)
		items = append(items, rssItem{
			Title:       fmt.Sprintf("[%s / %s] %s", strings.ToUpper(inc.Severity), strings.ToUpper(inc.Status), inc.Title),
			Link:        baseURL + "/#incidents",
			Description: inc.Body,
			GUID:        inc.ID,
			PubDate:     pub,
		})
	}

	feed := rssFeed{
		Version: "2.0",
		Channel: rssChannel{
			Title:       siteTitle + " · 状态事件订阅",
			Link:        baseURL + "/",
			Description: site.Description,
			PubDate:     time.Now().UTC().Format(time.RFC1123Z),
			Items:       items,
		},
	}

	w.Header().Set("Content-Type", "application/rss+xml; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(xml.Header))
	enc := xml.NewEncoder(w)
	enc.Indent("", "  ")
	_ = enc.Encode(feed)
}

func (s *Server) handleNodesICal(w http.ResponseWriter, r *http.Request) {
	nodes, err := s.hub.SnapshotNodes(false, false, false)
	if err != nil {
		http.Error(w, "failed to load nodes", http.StatusInternalServerError)
		return
	}
	site, _ := s.core.GetSettings()
	calName := strings.TrimSpace(site.SiteName)
	if calName == "" {
		calName = "Beacon"
	}

	var b strings.Builder
	b.WriteString("BEGIN:VCALENDAR\r\n")
	b.WriteString("VERSION:2.0\r\n")
	b.WriteString("PRODID:-//Beacon//Node Expiry Calendar//ZH\r\n")
	b.WriteString("CALSCALE:GREGORIAN\r\n")
	b.WriteString("X-WR-CALNAME:" + escapeICalText(calName+" 节点到期日历") + "\r\n")

	stamp := time.Now().UTC().Format("20060102T150405Z")
	for _, n := range nodes {
		if n.ExpiredAt <= 0 {
			continue
		}
		expDate := time.Unix(n.ExpiredAt, 0).UTC()
		nextDate := expDate.Add(24 * time.Hour)

		summary := fmt.Sprintf("[续费提醒] %s", n.Name)
		if n.Provider != "" {
			summary += " (" + n.Provider + ")"
		}
		descParts := []string{
			fmt.Sprintf("分组: %s", n.Group),
			fmt.Sprintf("地区: %s", n.Region),
		}
		if n.Price > 0 {
			descParts = append(descParts, fmt.Sprintf("费用: %.2f %s / %d天", n.Price, n.Currency, n.BillingCycle))
		}
		if n.AutoRenew {
			descParts = append(descParts, "已开启自动续费")
		}

		b.WriteString("BEGIN:VEVENT\r\n")
		b.WriteString("UID:beacon-expiry-" + n.ID + "@beacon\r\n")
		b.WriteString("DTSTAMP:" + stamp + "\r\n")
		b.WriteString("DTSTART;VALUE=DATE:" + expDate.Format("20060102") + "\r\n")
		b.WriteString("DTEND;VALUE=DATE:" + nextDate.Format("20060102") + "\r\n")
		b.WriteString("SUMMARY:" + escapeICalText(summary) + "\r\n")
		b.WriteString("DESCRIPTION:" + escapeICalText(strings.Join(descParts, "\n")) + "\r\n")
		b.WriteString("BEGIN:VALARM\r\n")
		b.WriteString("ACTION:DISPLAY\r\n")
		b.WriteString("TRIGGER:-P3D\r\n")
		b.WriteString("DESCRIPTION:" + escapeICalText(n.Name+" 将于 3 天后到期") + "\r\n")
		b.WriteString("END:VALARM\r\n")
		b.WriteString("END:VEVENT\r\n")
	}
	b.WriteString("END:VCALENDAR\r\n")

	w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	w.Header().Set("Content-Disposition", `inline; filename="beacon-nodes-expiry.ics"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(b.String()))
}

func escapeICalText(s string) string {
	r := strings.NewReplacer(
		`\`, `\\`,
		`;`, `\;`,
		`,`, `\,`,
		"\r\n", `\n`,
		"\n", `\n`,
	)
	return r.Replace(s)
}
