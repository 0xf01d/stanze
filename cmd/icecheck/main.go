// Command icecheck joins a room over the websocket and prints the ICE server
// list that the server hands to a browser. A diagnostic tool, not the server.
//
// The list is not part of the join: a credential is a portable UDP relay, so it
// is minted only for a pair the frame names, a live member of the same room,
// once per connection (#223). A lone probe has nobody to name, so the server
// answers `sealed-only` and this tool prints that instead of an empty list.
package main

import (
	"crypto/rand"
	"encoding/base32"
	"encoding/json"
	"flag"
	"fmt"
	"net/url"
	"os"
	"time"

	"github.com/gorilla/websocket"
)

var b32Lower = base32.NewEncoding("abcdefghijklmnopqrstuvwxyz234567").WithPadding(base32.NoPadding)

func main() {
	base := flag.String("base", "", "https base url to probe (required)")
	room := flag.String("room", "", "room id (created when empty)")
	peer := flag.String("peer", "", "the id the relay ask names (a credential is minted for a named pair only)")
	flag.Parse()

	httpBase := *base
	parsed, err := url.Parse(httpBase)
	if err != nil || parsed.Host == "" {
		fmt.Fprintln(os.Stderr, "-base must be an absolute http(s) url, e.g. https://host")
		os.Exit(1)
	}
	scheme := "wss"
	if parsed.Scheme == "http" {
		scheme = "ws"
	}
	parsed.Scheme = scheme
	parsed.Path = "/ws"

	u := parsed

	id := *room
	if id == "" {
		// The first join creates the room, so a local name is enough.
		b := make([]byte, 16)
		if _, err := rand.Read(b); err != nil {
			fmt.Fprintln(os.Stderr, "new room:", err)
			os.Exit(1)
		}
		id = b32Lower.EncodeToString(b)
	}
	fmt.Println("room:", id)

	conn, _, err := websocket.DefaultDialer.Dial(u.String(), nil)
	if err != nil {
		fmt.Fprintln(os.Stderr, "dial:", err)
		os.Exit(1)
	}
	defer conn.Close()
	conn.SetReadDeadline(time.Now().Add(10 * time.Second))

	if err := conn.WriteJSON(map[string]any{"t": "join", "room": id}); err != nil {
		fmt.Fprintln(os.Stderr, "join:", err)
		os.Exit(1)
	}
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			fmt.Fprintln(os.Stderr, "read:", err)
			os.Exit(1)
		}
		var msg struct {
			T    string `json:"t"`
			Self string `json:"self"`
			Code string `json:"code"`
			Ice  []struct {
				URLs       any    `json:"urls"`
				Username   string `json:"username"`
				Credential string `json:"credential"`
			} `json:"ice"`
		}
		if err := json.Unmarshal(data, &msg); err != nil {
			continue
		}
		switch msg.T {
		case "joined":
			// The join carries no credential. Ask for one, naming the peer the
			// frame is for; with no -peer there is nobody to name and the
			// server refuses the frame, which is the rule this tool exists to
			// show.
			ask := map[string]any{"t": "ice"}
			if *peer != "" {
				ask["to"] = *peer
			}
			if err := conn.WriteJSON(ask); err != nil {
				fmt.Fprintln(os.Stderr, "ice:", err)
				os.Exit(1)
			}
		case "ice":
			out, _ := json.MarshalIndent(msg.Ice, "", "  ")
			fmt.Println(string(out))
			for _, s := range msg.Ice {
				if s.Username != "" {
					fmt.Println("USER=" + s.Username)
					fmt.Println("PASS=" + s.Credential)
				}
			}
			return
		case "error":
			// sealed-only is the answer to an ask that named no pair; relay-off
			// and relay-exhausted say the relay itself is not on offer here.
			fmt.Println("no credential:", msg.Code)
			return
		}
	}
}
