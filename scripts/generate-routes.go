// Run from the package root with go run scripts/generate-routes.go.
package main

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
)

var operations = map[string]string{}

func walk(root ast.Node, prefix string) {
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
			walk(call.Args[1], route)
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
	names := make([]string, 0, len(operations))
	for name := range operations {
		names = append(names, name)
	}
	sort.Strings(names)
	var out strings.Builder
	out.WriteString("// Generated from Multica's Go router by scripts/generate-routes.go.\nexport const routes = {\n")
	for _, name := range names {
		fmt.Fprintf(&out, "  %s: %s,\n", name, operations[name])
	}
	out.WriteString("} as const;\n")
	if err := os.WriteFile("src/routes.ts", []byte(out.String()), 0644); err != nil {
		panic(err)
	}
}
