export default function PdfFormToolbar({ form, onSave, disabled = false, saveLabel = "Save" }) {
  return (
    <div className="mb-3 text-sm" aria-live="polite">
      {form.loading ? <p className="text-slate-400">Loading editable fields...</p> : null}
      {form.fields.length ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-indigo-700 bg-indigo-950/30 p-3">
          <p className="text-indigo-200">
            {form.fields.length} PDF fields. Click a blue field to edit{onSave ? ", then save your changes." : ` using Fill Form, then press ${saveLabel}.`}
          </p>
          {onSave ? (
            <button
              type="button"
              onClick={onSave}
              disabled={!form.hasChanges || form.saving || disabled}
              className="rounded border border-indigo-500 px-3 py-1 text-indigo-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {form.saving ? "Saving fields..." : form.hasChanges ? "Save form changes" : "Form fields saved"}
            </button>
          ) : form.hasChanges ? <span className="text-amber-200">Unsaved form changes</span> : null}
        </div>
      ) : null}
      {form.notice ? <p className="mt-2 text-amber-300" role="alert">{form.notice}</p> : null}
    </div>
  );
}
