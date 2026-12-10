import { useCallback, useEffect, useRef, useState } from "react";
import api from "../api/client";
import { extractApiErrorMessage } from "../lib/errorMessage";

export default function usePdfFormFields(endpoint, scope = endpoint) {
  const [fields, setFields] = useState([]);
  const [values, setValues] = useState({});
  const [savedValues, setSavedValues] = useState({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const requestGeneration = useRef(0);

  const initialize = useCallback((nextFields) => {
    const initialValues = Object.fromEntries(nextFields.map((field) => [field.name, field.value ?? ""]));
    setFields(nextFields);
    setValues(initialValues);
    setSavedValues(initialValues);
    setNotice("");
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    requestGeneration.current += 1;
    initialize([]);
    setSaving(false);
    setLoading(Boolean(endpoint));
    if (endpoint) {
      api.get(endpoint, { signal: controller.signal })
        .then(({ data }) => {
          if (!controller.signal.aborted) initialize(data.fields || []);
        })
        .catch((err) => {
          if (!controller.signal.aborted) setNotice(extractApiErrorMessage(err, "Could not load editable PDF fields."));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }
    return () => controller.abort();
  }, [endpoint, scope, initialize]);

  const changedValues = Object.fromEntries(
    Object.entries(values).filter(([name, value]) => value !== savedValues[name])
  );
  const hasChanges = Object.keys(changedValues).length > 0;

  useEffect(() => {
    if (!hasChanges) return undefined;
    const beforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [hasChanges]);

  const changeField = (name, value) => setValues((previous) => ({ ...previous, [name]: value }));
  const markSaved = (submittedValues) => setSavedValues((previous) => ({ ...previous, ...submittedValues }));

  const save = async () => {
    if (!hasChanges) return null;
    if (!endpoint) throw new Error("Save this form using the document Save button.");
    const generation = requestGeneration.current;
    const submittedValues = { ...changedValues };
    setSaving(true);
    setNotice("");
    try {
      const { data } = await api.put(endpoint, { values: submittedValues });
      if (generation === requestGeneration.current) markSaved(submittedValues);
      return generation === requestGeneration.current ? data : null;
    } catch (err) {
      if (generation === requestGeneration.current) setNotice(extractApiErrorMessage(err, "Failed to save PDF form fields."));
      throw err;
    } finally {
      if (generation === requestGeneration.current) setSaving(false);
    }
  };

  const confirmClose = (performClose) => {
    if (!hasChanges || window.confirm("You have unsaved PDF field changes. Close without saving?")) performClose();
  };

  return { fields, values, changedValues, hasChanges, loading, saving, notice, initialize, changeField, markSaved, save, confirmClose };
}
