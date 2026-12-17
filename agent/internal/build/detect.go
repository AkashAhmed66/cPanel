package build

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Plan says how a source tree will be built. Kind "dockerfile" uses the user's own file.
type Plan struct {
	Kind       string `json:"kind"`
	Port       int    `json:"port"`
	Dockerfile string `json:"-"` // generated content; empty for kind "dockerfile"
}

var ErrUndetected = errors.New("could not detect a framework: add a Dockerfile, or a package.json, requirements.txt, go.mod, composer.json or index.html")

func exists(dir, name string) bool { _, err := os.Stat(filepath.Join(dir, name)); return err == nil }

// Detect inspects dir. A Dockerfile (at dockerfile, default "Dockerfile") always wins.
func Detect(dir, dockerfile string) (*Plan, error) {
	if dockerfile == "" {
		dockerfile = "Dockerfile"
	}
	if exists(dir, dockerfile) {
		return &Plan{Kind: "dockerfile", Port: exposedPort(filepath.Join(dir, dockerfile))}, nil
	}
	switch {
	case exists(dir, "docker-compose.yml") || exists(dir, "docker-compose.yaml") || exists(dir, "compose.yaml"):
		return nil, errors.New("compose projects are not supported by this deployment type yet")
	case exists(dir, "package.json"):
		return nodePlan(dir)
	case exists(dir, "requirements.txt") || exists(dir, "pyproject.toml"):
		return pythonPlan(dir), nil
	case exists(dir, "go.mod"):
		return &Plan{Kind: "go", Port: 8080, Dockerfile: goDockerfile}, nil
	case exists(dir, "composer.json") || exists(dir, "index.php"):
		return &Plan{Kind: "php", Port: 80, Dockerfile: "FROM php:8.3-apache\nCOPY . /var/www/html/\nEXPOSE 80\n"}, nil
	case exists(dir, "index.html"):
		return &Plan{Kind: "static", Port: 80, Dockerfile: "FROM nginx:1.27-alpine\nCOPY . /usr/share/nginx/html\nEXPOSE 80\n"}, nil
	}
	return nil, ErrUndetected
}

func exposedPort(file string) int {
	b, err := os.ReadFile(file)
	if err != nil {
		return 0
	}
	for _, l := range strings.Split(string(b), "\n") {
		f := strings.Fields(l)
		if len(f) >= 2 && strings.EqualFold(f[0], "EXPOSE") {
			var p int
			if _, err := fmt.Sscanf(strings.Split(f[1], "/")[0], "%d", &p); err == nil {
				return p
			}
		}
	}
	return 0
}

func nodePlan(dir string) (*Plan, error) {
	b, err := os.ReadFile(filepath.Join(dir, "package.json"))
	if err != nil {
		return nil, err
	}
	var pkg struct {
		Scripts map[string]string `json:"scripts"`
	}
	if err := json.Unmarshal(b, &pkg); err != nil {
		return nil, fmt.Errorf("package.json is not valid JSON: %w", err)
	}
	if pkg.Scripts["start"] == "" {
		return nil, errors.New(`package.json has no "start" script; add one or provide a Dockerfile`)
	}
	install := "npm install"
	if exists(dir, "package-lock.json") {
		install = "npm ci"
	}
	df := "FROM node:22-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN " + install + "\nCOPY . .\n"
	if pkg.Scripts["build"] != "" {
		df += "RUN npm run build\n"
	}
	df += "ENV NODE_ENV=production PORT=3000\nEXPOSE 3000\nCMD [\"npm\", \"start\"]\n"
	return &Plan{Kind: "node", Port: 3000, Dockerfile: df}, nil
}

func pythonPlan(dir string) *Plan {
	df := "FROM python:3.12-slim\nWORKDIR /app\nCOPY . .\n"
	switch {
	case exists(dir, "requirements.txt"):
		df += "RUN pip install --no-cache-dir -r requirements.txt\n"
	default:
		df += "RUN pip install --no-cache-dir .\n"
	}
	cmd := `CMD ["python", "app.py"]`
	switch {
	case exists(dir, "manage.py"):
		cmd = `CMD ["python", "manage.py", "runserver", "0.0.0.0:8000"]`
	case !exists(dir, "app.py") && exists(dir, "main.py"):
		cmd = `CMD ["python", "main.py"]`
	}
	return &Plan{Kind: "python", Port: 8000, Dockerfile: df + "ENV PORT=8000\nEXPOSE 8000\n" + cmd + "\n"}
}

const goDockerfile = `FROM golang:1.23-alpine AS build
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -o /app .
FROM alpine:3.20
COPY --from=build /app /app
ENV PORT=8080
EXPOSE 8080
CMD ["/app"]
`
