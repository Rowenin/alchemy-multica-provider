// Run from the package root with go run scripts/generate-routes.go.
package main

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

var operations = map[string]string{}

func walk(root ast.Node, prefix string) {
	walkNamed(root, prefix, "")
}

// multica server/ee/README.md: ee packages mount their own routes, and their handler names (List, Create) repeat across packages.
func walkNamed(root ast.Node, prefix string, qualifier string) {
	ast.Inspect(root, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok || len(call.Args) != 2 {
			return true
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		literal, ok := call.Args[0].(*ast.BasicLit)
		if !ok || literal.Kind != token.STRING {
			return true
		}
		segment, err := strconv.Unquote(literal.Value)
		if err != nil {
			panic(err)
		}
		route := path.Join(prefix, segment)
		method := sel.Sel.Name
		if method == "Route" {
			walkNamed(call.Args[1], route, qualifier)
			return false
		}
		switch method {
		case "Get", "Post", "Put", "Patch", "Delete", "Head":
		default:
			return true
		}
		handler, ok := call.Args[1].(*ast.SelectorExpr)
		if !ok || !strings.HasPrefix(route, "/api/") {
			return true
		}
		name := handler.Sel.Name
		if qualifier != "" {
			name = qualifier + "." + name
		}
		value := fmt.Sprintf("[%q, %q]", strings.ToUpper(method), route)
		if old, found := operations[name]; found && old != value {
			// Keep aliases addressable by path through request().
			return false
		}
		operations[name] = value
		return false
	})
}

func main() {
	file, err := parser.ParseFile(token.NewFileSet(), "repo/multica/server/cmd/server/router.go", nil, 0)
	if err != nil {
		panic(err)
	}
	for _, decl := range file.Decls {
		if f, ok := decl.(*ast.FuncDecl); ok && f.Name.Name == "NewRouterWithOptions" {
			walk(f.Body, "")
		}
	}
	packages, err := filepath.Glob("repo/multica/server/ee/*/handler.go")
	if err != nil {
		panic(err)
	}
	for _, source := range packages {
		file, err := parser.ParseFile(token.NewFileSet(), source, nil, 0)
		if err != nil {
			panic(err)
		}
		for _, decl := range file.Decls {
			if f, ok := decl.(*ast.FuncDecl); ok && f.Name.Name == "Mount" {
				walkNamed(f.Body, "", file.Name.Name)
			}
		}
	}
	names := make([]string, 0, len(operations))
	for name := range operations {
		names = append(names, name)
	}
	sort.Strings(names)
	var out strings.Builder
	out.WriteString("// Generated from Multica's Go router by scripts/generate-routes.go.\nexport const routes = {\n")
	for _, name := range names {
		key := name
		if strings.Contains(name, ".") {
			key = strconv.Quote(name)
		}
		fmt.Fprintf(&out, "  %s: %s,\n", key, operations[name])
	}
	out.WriteString("} as const;\n")
	if err := os.WriteFile("src/routes.ts", []byte(out.String()), 0644); err != nil {
		panic(err)
	}
}
