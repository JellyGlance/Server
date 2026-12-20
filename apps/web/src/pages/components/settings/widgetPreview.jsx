import { createElement, Fragment, useEffect, useMemo, useState } from "react";
import { Modal, Spinner } from "react-bootstrap";
import { useTranslation } from "react-i18next";
import axios from "../../../lib/axios_instance";
import { renderTemplate } from "../../../lib/homarr-preview";
import { HOMARR_REQUEST_ID, homarrFromPack } from "../../../lib/widgetSnippets";
import "../../css/settings/widgetPreview.css";

// Settings → Homarr & Homepage preview: the exact template Homarr gets, rendered with live data
// through look-alikes of the Mantine components it uses. Close to Homarr, not pixel-identical.

const PALETTE = {
  dark: "#c1c2c5", gray: "#868e96", red: "#fa5252", pink: "#e64980", grape: "#be4bdb", violet: "#7950f2",
  indigo: "#4c6ef5", blue: "#228be6", cyan: "#15aabf", teal: "#12b886", green: "#40c057", lime: "#82c91e",
  yellow: "#fab005", orange: "#fd7e14", dimmed: "#909296",
};
const FONT = { xs: 12, sm: 14, md: 16, lg: 18, xl: 20 };
const SPACE = { xs: 10, sm: 12, md: 16, lg: 20, xl: 32 };
const RADIUS = { xs: 2, sm: 4, md: 8, lg: 16, xl: 32 };

const color = (value) => (value ? PALETTE[value] || value : undefined);
const space = (value) => (typeof value === "number" ? value : SPACE[value] ?? value);
const size = (value) => (typeof value === "number" ? value : value);

function baseStyle(props) {
  const style = {};
  if (props.p != null) style.padding = space(props.p);
  if (props.py != null) style.paddingBlock = space(props.py);
  if (props.px != null) style.paddingInline = space(props.px);
  if (props.h != null) style.height = size(props.h);
  if (props.w != null) style.width = size(props.w);
  if (props.miw != null) style.minWidth = size(props.miw);
  if (props.mih != null) style.minHeight = size(props.mih);
  if (props.maw != null) style.maxWidth = size(props.maw);
  if (props.flex != null) style.flex = props.flex;
  if (props.ta) style.textAlign = props.ta;
  return { ...style, ...(props.style || {}) };
}

function flex(direction) {
  return function FlexBox({ props, children }) {
    const style = {
      display: "flex",
      flexDirection: direction,
      gap: space(props.gap ?? (direction === "column" ? "md" : "md")),
      flexWrap: direction === "row" && props.wrap !== "nowrap" ? "wrap" : "nowrap",
      justifyContent: props.justify,
      alignItems: props.align ?? (direction === "row" ? "center" : undefined),
      ...baseStyle(props),
    };
    return <div style={style}>{children}</div>;
  };
}

function initials(name = "") {
  return String(name).split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
}

const COMPONENTS = {
  Stack: flex("column"),
  Group: flex("row"),
  Box: ({ props, children }) => <div style={baseStyle(props)}>{children}</div>,
  Card: ({ props, children }) => <div className="jg-preview-card" style={baseStyle(props)}>{children}</div>,
  Text: ({ props, children }) => (
    <div
      style={{
        fontSize: FONT[props.size] || FONT.sm,
        fontWeight: props.fw,
        lineHeight: props.lh,
        color: props.c === "dimmed" ? PALETTE.dimmed : color(props.c),
        textTransform: props.tt,
        ...(props.truncate ? { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } : {}),
        ...baseStyle(props),
      }}
    >
      {children}
    </div>
  ),
  Badge: ({ props, children }) => {
    const tone = color(props.color) || PALETTE.blue;
    return (
      <span className={`jg-preview-badge jg-preview-badge-${props.size || "md"}`} style={{ color: tone, background: `${tone}26`, ...baseStyle(props) }}>
        {children}
      </span>
    );
  },
  Avatar: ({ props }) => {
    const px = typeof props.size === "number" ? props.size : 38;
    const [broken, setBroken] = useState(false);
    const style = { width: px, height: px, borderRadius: RADIUS[props.radius] ?? 999, flexShrink: 0 };
    if (props.src && !broken) return <img alt="" src={props.src} style={{ ...style, objectFit: "cover" }} onError={() => setBroken(true)} />;
    return (
      <span className="jg-preview-avatar" style={{ ...style, fontSize: Math.max(8, px * 0.42) }}>
        {initials(props.name)}
      </span>
    );
  },
  Image: ({ props }) => {
    const [failed, setFailed] = useState(false);
    const src = failed ? props.fallbackSrc : props.src || props.fallbackSrc;
    return (
      <img
        alt=""
        src={src}
        onError={() => setFailed(true)}
        style={{ width: size(props.w), height: size(props.h), objectFit: props.fit || "cover", borderRadius: RADIUS[props.radius] ?? 4, display: "block", ...baseStyle(props) }}
      />
    );
  },
  Progress: ({ props }) => (
    <div className="jg-preview-progress" style={baseStyle(props)}>
      <span style={{ width: `${Math.max(0, Math.min(100, Number(props.value) || 0))}%`, background: color(props.color) || PALETTE.blue }} />
    </div>
  ),
  "Progress.Root": ({ props, children }) => (
    <div className="jg-preview-progress jg-preview-progress-stack" style={{ height: props.size === "md" ? 8 : 6, ...baseStyle(props) }}>
      {children}
    </div>
  ),
  "Progress.Section": ({ props }) => (
    <span style={{ width: `${Math.max(0, Math.min(100, Number(props.value) || 0))}%`, background: color(props.color) || PALETTE.blue }} />
  ),
  BackgroundImage: ({ props, children }) => (
    <div style={{ backgroundImage: props.src ? `url("${String(props.src).replace(/"/g, "")}")` : undefined, backgroundSize: "cover", borderRadius: RADIUS[props.radius] ?? 8, ...baseStyle(props) }}>
      {children}
    </div>
  ),
  RingProgress: ({ props }) => {
    const px = props.size || 120;
    const thickness = props.thickness || 12;
    const radius = (px - thickness) / 2;
    const circumference = 2 * Math.PI * radius;
    const value = Math.max(0, Math.min(100, Number(props.sections?.[0]?.value) || 0));
    return (
      <div style={{ position: "relative", width: px, height: px, flexShrink: 0 }}>
        <svg width={px} height={px}>
          <circle cx={px / 2} cy={px / 2} r={radius} stroke="rgba(128,128,128,0.2)" strokeWidth={thickness} fill="none" />
          <circle
            cx={px / 2}
            cy={px / 2}
            r={radius}
            stroke={color(props.sections?.[0]?.color) || PALETTE.blue}
            strokeWidth={thickness}
            fill="none"
            strokeLinecap={props.roundCaps ? "round" : "butt"}
            strokeDasharray={`${(value / 100) * circumference} ${circumference}`}
            transform={`rotate(-90 ${px / 2} ${px / 2})`}
          />
        </svg>
        <div className="jg-preview-ring-label">{props.label}</div>
      </div>
    );
  },
  Anchor: ({ props, children }) => (
    <a href={props.href} target="_blank" rel="noreferrer" title={props.title} style={baseStyle(props)}>
      {children}
    </a>
  ),
  ActionButton: ({ props, children }) => (
    <button type="button" className="jg-preview-action" style={{ color: color(props.color) || PALETTE.gray }} title="Runs from Homarr">
      {children}
    </button>
  ),
  Table: ({ children }) => <table className="jg-preview-table">{children}</table>,
  "Table.Thead": ({ children }) => <thead>{children}</thead>,
  "Table.Tbody": ({ children }) => <tbody>{children}</tbody>,
  "Table.Tr": ({ children }) => <tr>{children}</tr>,
  "Table.Th": ({ children }) => <th>{children}</th>,
  "Table.Td": ({ children }) => <td>{children}</td>,
};

function Unknown({ children }) {
  return <>{children}</>;
}

// Turns the interpreter's tree into React elements (keys from position; it is a static snapshot).
function toReact(node, key = "0") {
  if (Array.isArray(node)) return node.map((child, index) => toReact(child, `${key}.${index}`));
  if (!node || typeof node !== "object" || !node.type) return node;
  const Component = COMPONENTS[node.type] || Unknown;
  const props = { ...node.props };
  for (const [name, value] of Object.entries(props)) {
    if (value && typeof value === "object" && value.type) props[name] = toReact(value, `${key}.${name}`);
  }
  return createElement(Component, { key, props }, toReact(node.children, key));
}

const SIZES = [
  { id: "small", width: 280, height: 190 },
  { id: "wide", width: 460, height: 230 },
  { id: "tall", width: 300, height: 380 },
];

export default function WidgetPreview({ widget, host, onHide }) {
  const { t } = useTranslation();
  const [state, setState] = useState({ loading: true, data: null, error: "" });
  const [sizeId, setSizeId] = useState("small");
  const definition = useMemo(() => (widget ? homarrFromPack(host, widget) : null), [host, widget]);
  const path = definition?.requests?.[HOMARR_REQUEST_ID]?.path || "";
  const needsItem = path.includes("{option:");

  useEffect(() => {
    if (!widget) return undefined;
    let cancelled = false;
    setState({ loading: true, data: null, error: "" });
    if (needsItem) {
      setState({ loading: false, data: {}, error: t("SETTINGS_PAGE.WIDGET_PREVIEW_NEEDS_ITEM") });
      return undefined;
    }
    axios
      .get(path)
      .then((response) => !cancelled && setState({ loading: false, data: response.data, error: "" }))
      .catch((error) => !cancelled && setState({ loading: false, data: {}, error: error.response?.data?.error || error.message }));
    return () => {
      cancelled = true;
    };
  }, [needsItem, path, t, widget]);

  const rendered = useMemo(() => {
    if (!definition || state.loading) return null;
    try {
      return toReact(renderTemplate(definition.template, { data: { [HOMARR_REQUEST_ID]: state.data || {} }, options: {} }, (type, props, children) => ({ type, props, children })));
    } catch (error) {
      return <p className="jg-preview-error">{error.message}</p>;
    }
  }, [definition, state]);

  const frame = SIZES.find((entry) => entry.id === sizeId) || SIZES[0];

  return (
    <Modal show={Boolean(widget)} onHide={onHide} centered size="lg" className="jg-preview-modal">
      <Modal.Header closeButton>
        <Modal.Title>{widget?.name}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <div className="jg-preview-toolbar">
          {SIZES.map((entry) => (
            <button key={entry.id} type="button" className={entry.id === sizeId ? "is-active" : undefined} onClick={() => setSizeId(entry.id)}>
              {t(`SETTINGS_PAGE.WIDGET_PREVIEW_${entry.id.toUpperCase()}`)}
            </button>
          ))}
          <code>{path}</code>
        </div>
        <div className="jg-preview-stage">
          <div className="jg-preview-tile" style={{ width: frame.width, height: frame.height }}>
            {state.loading ? <Spinner animation="border" size="sm" /> : <Fragment>{rendered}</Fragment>}
          </div>
        </div>
        {state.error ? <p className="jg-preview-error">{state.error}</p> : null}
        <p className="jg-preview-note">{t("SETTINGS_PAGE.WIDGET_PREVIEW_NOTE")}</p>
      </Modal.Body>
    </Modal>
  );
}
