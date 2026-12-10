import { useEffect, useRef, useState } from "react";
import { loadPdfFromUrl } from "../lib/pdf";

// PDF.js throws "Cannot use the same canvas during multiple render() operations"
// when a render task is still running and another one starts.  React StrictMode
// double-invocation, dep-array churn, and parent re-renders can all trigger this,
// so we keep track of the current task and cancel it before starting a new one.

// Render a single annotation overlay on top of the PDF page.
// `annotation` carries normalized [0..1] coords; the parent denormalizes via `viewport`.
function AnnotationOverlay({ annotation, viewport, readOnly, onClick }) {
  const left = annotation.x * viewport.width;
  const top = annotation.y * viewport.height;
  const width = annotation.width * viewport.width;
  const height = annotation.height * viewport.height;
  const baseStyle = {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`
  };

  if (annotation.kind === "highlight") {
    return (
      <div
        className={`absolute rounded-sm ${readOnly ? "pointer-events-none" : "cursor-pointer"}`}
        style={{
          ...baseStyle,
          backgroundColor: annotation.color,
          opacity: 0.35,
          mixBlendMode: "multiply"
        }}
        onClick={onClick}
        title={annotation.text || "highlight"}
      />
    );
  }

  if (annotation.kind === "drawing") {
    let parsedPaths = [];
    try {
      parsedPaths = annotation.paths ? JSON.parse(annotation.paths) : [];
    } catch {
      parsedPaths = [];
    }
    return (
      <svg
        className={`absolute ${readOnly ? "pointer-events-none" : "cursor-pointer"}`}
        style={baseStyle}
        viewBox={`0 0 ${width} ${height}`}
        onClick={onClick}
      >
        {parsedPaths.map((path, idx) => {
          if (!Array.isArray(path) || path.length < 2) return null;
          const d = path
            .map(([px, py], i) => `${i === 0 ? "M" : "L"} ${px * width} ${py * height}`)
            .join(" ");
          return (
            <path
              key={idx}
              d={d}
              fill="none"
              stroke={annotation.color}
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        })}
      </svg>
    );
  }

  if (annotation.kind === "text") {
    return (
      <div
        className={`absolute rounded border bg-yellow-50 px-2 py-1 text-xs shadow-sm ${readOnly ? "pointer-events-none" : "cursor-pointer"}`}
        style={{
          ...baseStyle,
          borderColor: annotation.color,
          color: "#1f2937",
          overflow: "auto"
        }}
        onClick={onClick}
      >
        {annotation.text || "(empty comment)"}
      </div>
    );
  }

  return null;
}

function PdfFormFieldOverlay({ field, viewport, value, onChange, editable }) {
  const style = {
    left: `${field.x * viewport.width}px`,
    top: `${field.y * viewport.height}px`,
    width: `${field.width * viewport.width}px`,
    height: `${field.height * viewport.height}px`
  };
  const baseClass = "absolute z-20 box-border rounded-sm border border-indigo-500 bg-white/95 text-slate-900 shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-400";

  if (field.type === "checkbox") {
    return (
      <label key={field.id} className="absolute z-20 flex cursor-pointer items-center justify-center" style={style} title={field.label}>
        <input
          aria-label={field.label}
          type="checkbox"
          checked={value === field.option}
          disabled={field.read_only || !editable}
          onChange={(event) => onChange(field.name, event.target.checked ? field.option : "/Off")}
          className="h-full w-full cursor-pointer accent-indigo-600 disabled:cursor-not-allowed"
        />
      </label>
    );
  }

  if (field.type === "radio") {
    return (
      <label key={field.id} className="absolute z-20 flex cursor-pointer items-center justify-center" style={style} title={field.label}>
        <input
          aria-label={`${field.label}: ${field.option || "choice"}`}
          name={`pdf-field-${field.name}`}
          type="radio"
          checked={value === field.option}
          disabled={field.read_only || !editable}
          onChange={() => onChange(field.name, field.option)}
          className="h-full w-full cursor-pointer accent-indigo-600 disabled:cursor-not-allowed"
        />
      </label>
    );
  }

  if (field.type === "select") {
    return (
      <select
        key={field.id}
        aria-label={field.label}
        title={field.label}
        disabled={field.read_only || !editable}
        value={value ?? ""}
        onChange={(event) => onChange(field.name, event.target.value)}
        className={`${baseClass} px-1 text-xs disabled:cursor-not-allowed disabled:bg-slate-100`}
        style={style}
      >
        <option value="">Select...</option>
        {field.options.filter((option) => option.value !== "").map((option) => (
          <option key={`${field.name}-${option.value}`} value={option.value}>{option.label}</option>
        ))}
      </select>
    );
  }

  const common = {
    "aria-label": field.label,
    title: field.label,
    disabled: field.read_only || !editable,
    maxLength: field.max_length || undefined,
    value: value ?? "",
    onChange: (event) => onChange(field.name, event.target.value),
    className: `${baseClass} px-1 text-xs disabled:cursor-not-allowed disabled:bg-slate-100`,
    style
  };
  return field.type === "textarea" ? <textarea key={field.id} {...common} /> : <input key={field.id} type="text" {...common} />;
}

export default function PdfPageCanvas({
  fileUrl,
  pdfHttpHeaders,
  pageNumber,
  onPageViewport,
  overlays,
  annotations,
  freeDrawPaths,
  draftAnnotation,
  onAnnotationClick,
  onCanvasPointerDown,
  onCanvasPointerMove,
  onCanvasPointerUp,
  readOnlyAnnotations,
  formFields,
  formValues,
  onFormFieldChange,
  formFieldsEditable = true
}) {
  const canvasRef = useRef(null);
  const containerRef = useRef(null);
  const renderReadyRef = useRef(false);
  const [pageReady, setPageReady] = useState(false);
  // Stash the latest onPageViewport in a ref so its identity churn (callback
  // recreated on every parent render) does not retrigger the render effect.
  const onPageViewportRef = useRef(onPageViewport);
  useEffect(() => {
    onPageViewportRef.current = onPageViewport;
  }, [onPageViewport]);
  // Local state so annotation overlays re-render after the canvas is rasterized.
  const [renderedSize, setRenderedSize] = useState({ width: 0, height: 0 });

  // Overlay coordinates must follow the displayed canvas size when it shrinks
  // to fit the viewport, rather than the PDF's internal render resolution.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const observer = new ResizeObserver(() => {
      if (!renderReadyRef.current) return;
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return;
      setRenderedSize((previous) => previous.width === width && previous.height === height ? previous : { width, height });
      onPageViewportRef.current?.({ width, height });
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let renderTask = null;
    renderReadyRef.current = false;
    setPageReady(false);

    async function render() {
      if (!fileUrl || !canvasRef.current) return;
      try {
        const pdf = await loadPdfFromUrl(fileUrl, { httpHeaders: pdfHttpHeaders });
        if (cancelled) return;
        const page = await pdf.getPage(pageNumber);
        if (cancelled) return;

        const viewport = page.getViewport({ scale: 1.3 });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const context = canvas.getContext("2d");
        canvas.width = viewport.width;
        canvas.height = viewport.height;

        renderTask = page.render({ canvasContext: context, viewport });
        await renderTask.promise;

        if (!cancelled) {
          renderReadyRef.current = true;
          setPageReady(true);
          const { width, height } = canvas.getBoundingClientRect();
          setRenderedSize({ width, height });
          onPageViewportRef.current?.({ width, height });
        }
      } catch (err) {
        // RenderingCancelledException is expected when we cancel in cleanup.
        if (err && err.name === "RenderingCancelledException") return;
        // Swallow other errors silently — the surrounding UI handles fallbacks.
      }
    }

    render();
    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore — render may already be complete
        }
      }
    };
  }, [fileUrl, pageNumber, pdfHttpHeaders]);

  const containerWidth = renderedSize.width;
  const containerHeight = renderedSize.height;

  return (
    <div
      ref={containerRef}
      className="relative inline-block overflow-hidden rounded-xl border border-slate-700 bg-white"
      onMouseDown={onCanvasPointerDown}
      onMouseMove={onCanvasPointerMove}
      onMouseUp={onCanvasPointerUp}
      onMouseLeave={onCanvasPointerUp}
    >
      <canvas ref={canvasRef} className="block max-w-full" />

      {annotations?.map((annotation) => (
        <AnnotationOverlay
          key={annotation.id}
          annotation={annotation}
          viewport={{ width: containerWidth, height: containerHeight }}
          readOnly={readOnlyAnnotations}
          onClick={onAnnotationClick ? () => onAnnotationClick(annotation) : undefined}
        />
      ))}

      {/* Live free-draw preview – stroke captured while the admin is drawing. */}
      {freeDrawPaths && freeDrawPaths.length > 0 && containerWidth > 0 ? (
        <svg
          className="pointer-events-none absolute left-0 top-0"
          width={containerWidth}
          height={containerHeight}
        >
          {freeDrawPaths.map((path, idx) => {
            if (!Array.isArray(path) || path.length < 2) return null;
            const d = path
              .map(([px, py], i) => `${i === 0 ? "M" : "L"} ${px} ${py}`)
              .join(" ");
            return (
              <path
                key={idx}
                d={d}
                fill="none"
                stroke={draftAnnotation?.color || "#ef4444"}
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            );
          })}
        </svg>
      ) : null}

      {/* Draft text annotation rectangle (showing the bounds the admin is dragging). */}
      {draftAnnotation && draftAnnotation.kind === "text" ? (
        <div
          className="pointer-events-none absolute border-2 border-dashed"
          style={{
            left: `${draftAnnotation.x}px`,
            top: `${draftAnnotation.y}px`,
            width: `${draftAnnotation.width}px`,
            height: `${draftAnnotation.height}px`,
            borderColor: draftAnnotation.color
          }}
        />
      ) : null}

      {/* Draft highlight rectangle preview while dragging. */}
      {draftAnnotation && draftAnnotation.kind === "highlight" ? (
        <div
          className="pointer-events-none absolute"
          style={{
            left: `${draftAnnotation.x}px`,
            top: `${draftAnnotation.y}px`,
            width: `${draftAnnotation.width}px`,
            height: `${draftAnnotation.height}px`,
            backgroundColor: draftAnnotation.color,
            opacity: 0.35,
            mixBlendMode: "multiply"
          }}
        />
      ) : null}

      {overlays?.map((overlay) => (
        <div
          key={overlay.id}
          className={`absolute border-2 ${overlay.className || "border-emerald-500 bg-emerald-500/20"} cursor-pointer`}
          onClick={overlay.onClick}
          onDoubleClick={overlay.onDoubleClick}
          style={{
            left: `${overlay.x}px`,
            top: `${overlay.y}px`,
            width: `${overlay.width}px`,
            height: `${overlay.height}px`
          }}
        >
          {overlay.label ? (
            <span
              className="pointer-events-none absolute -top-5 left-0 max-w-full truncate rounded bg-slate-900/90 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white shadow"
              title={overlay.label}
            >
              {overlay.label}
            </span>
          ) : null}
        </div>
      ))}

      {pageReady && containerWidth > 0 && formFields?.length ? (
        <div
          className={formFieldsEditable ? "" : "pointer-events-none"}
          onMouseDown={(event) => event.stopPropagation()}
          onMouseMove={(event) => event.stopPropagation()}
          onMouseUp={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          {formFields.map((field) => (
            <PdfFormFieldOverlay
              key={field.id}
              field={field}
              viewport={{ width: containerWidth, height: containerHeight }}
              value={formValues?.[field.name] ?? field.value}
              onChange={onFormFieldChange || (() => {})}
              editable={formFieldsEditable}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
