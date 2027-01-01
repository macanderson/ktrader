{
  "schemaVersion": "1.0",
  "description": "One question to the lake's ClickHouse as its login ${login}. apps/lake/ask of macanderson/ktrader sends it and reads the answer.",
  "sessionType": "NonInteractiveCommands",
  "parameters": {
    "request": {
      "type": "String",
      "description": "What `lake ask` sends: a 1, then the question, its purpose, the format, the database and the parameters, each in base64 after a dot.",
      "allowedPattern": "^1(\\.[A-Za-z0-9+/=]*){4,}$"
    }
  },
  "properties": {
    "linux": {
      "commands": "runuser -u lake-${login} -- /usr/local/libexec/ktrader-lake-ask/answer.sh {{ request }}",
      "runAsElevated": true
    }
  }
}
