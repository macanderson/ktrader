// A stand-in for the program of apps/lake, for ../boot.sh on a checkout that has no loader yet.
// It does what ../../README.md asks of that program, "What the machine asks of the program",
// and nothing else: no bucket is read and no table is made.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

// What the machine hands to the program: ../../server/lake.sh and the unit of the loader.
var settings = []string{"REGION", "AWS_REGION", "LAKE_BUCKET", "TAPE_BUCKET", "MARKET_BUCKET", "CLICKHOUSE_USER", "CLICKHOUSE_PASSWORD"}

func problems() []string {
	var found []string
	for _, name := range settings {
		if os.Getenv(name) == "" {
			found = append(found, name+" is not set")
		}
	}
	client := http.Client{Timeout: 10 * time.Second}
	question, _ := http.NewRequest(http.MethodGet, "http://127.0.0.1:8123/?query=SELECT%201", nil)
	question.SetBasicAuth(os.Getenv("CLICKHOUSE_USER"), os.Getenv("CLICKHOUSE_PASSWORD"))
	answer, err := client.Do(question)
	if err != nil {
		return append(found, "ClickHouse does not answer: "+err.Error())
	}
	defer answer.Body.Close()
	body, _ := io.ReadAll(answer.Body)
	if strings.TrimSpace(string(body)) != "1" {
		found = append(found, "ClickHouse answers SELECT 1 with: "+string(body))
	}
	return found
}

func main() {
	command := ""
	if len(os.Args) > 1 {
		command = os.Args[1]
	}
	switch command {
	case "health":
		found := problems()
		said, _ := json.Marshal(map[string]any{
			"ok": len(found) == 0, "problems": found, "behindMinutes": 0, "unknownFields": 0,
		})
		fmt.Println(string(said))
		if len(found) > 0 {
			os.Exit(1)
		}
	case "load":
		stop := make(chan os.Signal, 1)
		signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
		<-stop
	default:
		fmt.Fprintln(os.Stderr, "The stand-in knows `health` and `load`.")
		os.Exit(2)
	}
}
