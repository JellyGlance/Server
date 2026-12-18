// Renders a Homarr custom-widget template (the JSX string the export produces) for the preview
// in Settings → Homarr & Homepage. JellyGlance's CSP has no 'unsafe-eval', and the template is
// data rather than code, so it is parsed with acorn and walked by a small evaluator that only
// knows the expression forms the templates use. Anything else renders as nothing.
import { Parser } from "acorn";
import jsx from "acorn-jsx";

const JsxParser = Parser.extend(jsx());

export function parseTemplate(template) {
  const program = JsxParser.parse(`(${template})`, { ecmaVersion: 2022, sourceType: "module" });
  return program.body[0]?.expression;
}

const SAFE_CALLS = new Set(["map", "slice", "toFixed", "toLocaleString", "join"]);
const BLOCKED_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function readMember(object, key) {
  if (object == null || BLOCKED_KEYS.has(key)) return undefined;
  return Object.prototype.hasOwnProperty.call(Object(object), key) || typeof object === "string" || Array.isArray(object)
    ? object[key]
    : undefined;
}

function binary(operator, left, right) {
  switch (operator) {
    case "+": return left + right;
    case "-": return left - right;
    case "*": return left * right;
    case "/": return left / right;
    case "%": return left % right;
    case "===": return left === right;
    case "!==": return left !== right;
    case "==": return left == right; // eslint-disable-line eqeqeq
    case "!=": return left != right; // eslint-disable-line eqeqeq
    case ">": return left > right;
    case "<": return left < right;
    case ">=": return left >= right;
    case "<=": return left <= right;
    default: return undefined;
  }
}

function jsxName(node) {
  if (node.type === "JSXIdentifier") return node.name;
  if (node.type === "JSXMemberExpression") return `${jsxName(node.object)}.${node.property.name}`;
  return "";
}

function jsxText(value) {
  // JSX whitespace rules: lines are trimmed and joined; whitespace-only text between tags drops.
  const lines = value.split(/\r?\n/);
  const kept = lines
    .map((line, index) => {
      let text = line.replace(/\t/g, " ");
      if (index > 0) text = text.replace(/^\s+/, "");
      if (index < lines.length - 1) text = text.replace(/\s+$/, "");
      return text;
    })
    .filter(Boolean);
  return kept.join(" ");
}

// Evaluates one AST node. `h(type, props, children)` builds an element; scope holds data/row/etc.
export function evaluate(node, scope, h) {
  if (!node) return undefined;
  switch (node.type) {
    case "Literal":
      return node.value;
    case "TemplateLiteral":
      return node.quasis.map((quasi, index) => quasi.value.cooked + (index < node.expressions.length ? String(evaluate(node.expressions[index], scope, h) ?? "") : "")).join("");
    case "Identifier":
      if (node.name === "undefined") return undefined;
      return Object.prototype.hasOwnProperty.call(scope, node.name) ? scope[node.name] : undefined;
    case "ChainExpression":
      return evaluate(node.expression, scope, h);
    case "MemberExpression": {
      const object = evaluate(node.object, scope, h);
      if (object == null) return undefined;
      const key = node.computed ? evaluate(node.property, scope, h) : node.property.name;
      return readMember(object, String(key));
    }
    case "ConditionalExpression":
      return evaluate(node.test, scope, h) ? evaluate(node.consequent, scope, h) : evaluate(node.alternate, scope, h);
    case "LogicalExpression": {
      const left = evaluate(node.left, scope, h);
      if (node.operator === "&&") return left ? evaluate(node.right, scope, h) : left;
      if (node.operator === "||") return left || evaluate(node.right, scope, h);
      return left ?? evaluate(node.right, scope, h);
    }
    case "BinaryExpression":
      return binary(node.operator, evaluate(node.left, scope, h), evaluate(node.right, scope, h));
    case "UnaryExpression": {
      const value = evaluate(node.argument, scope, h);
      if (node.operator === "!") return !value;
      if (node.operator === "-") return -value;
      return undefined;
    }
    case "ArrayExpression":
      return node.elements.map((element) => evaluate(element, scope, h));
    case "ObjectExpression": {
      const out = {};
      for (const property of node.properties) {
        if (property.type !== "Property") continue;
        const key = property.computed ? evaluate(property.key, scope, h) : property.key.name ?? property.key.value;
        if (BLOCKED_KEYS.has(String(key))) continue;
        out[key] = evaluate(property.value, scope, h);
      }
      return out;
    }
    case "ArrowFunctionExpression":
      return (...args) => {
        const inner = { ...scope };
        node.params.forEach((param, index) => {
          if (param.type === "Identifier") inner[param.name] = args[index];
        });
        return evaluate(node.body, inner, h);
      };
    case "CallExpression": {
      const callee = node.callee.type === "ChainExpression" ? node.callee.expression : node.callee;
      const args = node.arguments.map((arg) => evaluate(arg, scope, h));
      if (callee.type === "Identifier" && callee.name === "String") return String(args[0] ?? "");
      if (callee.type === "Identifier" && callee.name === "Number") return Number(args[0]);
      if (callee.type !== "MemberExpression") return undefined;
      const target = evaluate(callee.object, scope, h);
      const method = callee.property.name;
      if (target == null || !SAFE_CALLS.has(method) || typeof target[method] !== "function") return undefined;
      return target[method](...args);
    }
    case "JSXFragment":
      return node.children.map((child) => evaluate(child, scope, h)).filter((child) => child !== "" && child != null);
    case "JSXElement": {
      const props = {};
      for (const attribute of node.openingElement.attributes) {
        if (attribute.type !== "JSXAttribute") continue;
        const name = attribute.name.name;
        if (attribute.value == null) props[name] = true;
        else if (attribute.value.type === "Literal") props[name] = attribute.value.value;
        else props[name] = evaluate(attribute.value.expression ?? attribute.value, scope, h);
      }
      const children = node.children
        .map((child) => evaluate(child, scope, h))
        .filter((child) => child !== "" && child != null && child !== false);
      return h(jsxName(node.openingElement.name), props, children);
    }
    case "JSXText":
      return jsxText(node.value);
    case "JSXExpressionContainer":
      return node.expression.type === "JSXEmptyExpression" ? null : evaluate(node.expression, scope, h);
    default:
      return undefined;
  }
}

export function renderTemplate(template, scope, h) {
  return evaluate(parseTemplate(template), scope, h);
}
