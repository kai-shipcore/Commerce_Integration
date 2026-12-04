"use client";

/**
 * The automatic order dialog's target days, kept per user so they are still
 * there after a refresh, on another tab and on another computer
 * (fc_user_preferences, mirrored in localStorage for an instant first paint).
 *
 * They used to be component state only: every reload put all seven product
 * groups back on the default ranges.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { apiPath } from "@/lib/api-path";
import {
  AUTO_ORDER_TARGETS_KEY,
  normalizeStoredAutoOrderTargets,
  withSavedPlan,
  withoutSavedPlan,
  type StoredAutoOrderTargets,
  type TargetTierSettings,
} from "@/lib/planning/auto-order-targets";

const SAVE_DELAY_MS = 600;

function readLocal(): StoredAutoOrderTargets | null {
  try {
    const text = window.localStorage.getItem(AUTO_ORDER_TARGETS_KEY);
    return text ? normalizeStoredAutoOrderTargets(JSON.parse(text)) : null;
  } catch {
    return null;
  }
}

export function useAutoOrderTargets() {
  const [stored, setStored] = useState<StoredAutoOrderTargets>(() => normalizeStoredAutoOrderTargets(null));
  const [saveFailed, setSaveFailed] = useState(false);
  // The value `update` builds on: a second edit in the same tick must see the first.
  const storedRef = useRef(stored);
  // An edit made before the server answers must not be replaced by its answer.
  const editedRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<StoredAutoOrderTargets | null>(null);

  const flush = useCallback((keepalive = false) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    const value = pendingRef.current;
    if (!value) return;
    pendingRef.current = null;
    fetch(apiPath("/api/user/preferences"), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preferences: { [AUTO_ORDER_TARGETS_KEY]: value } }),
      keepalive,
    })
      .then((response) => setSaveFailed(!response.ok))
      .catch(() => setSaveFailed(true));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const adopt = (value: StoredAutoOrderTargets) => {
      storedRef.current = value;
      setStored(value);
    };
    const local = readLocal();
    if (local) adopt(local);
    fetch(apiPath(`/api/user/preferences?key=${AUTO_ORDER_TARGETS_KEY}`), { cache: "no-store" })
      .then((response) => response.json() as Promise<{ success?: boolean; data?: Record<string, unknown> }>)
      .then((json) => {
        const value = json.success ? json.data?.[AUTO_ORDER_TARGETS_KEY] : undefined;
        if (cancelled || editedRef.current || value === undefined) return;
        adopt(normalizeStoredAutoOrderTargets(value));
      })
      .catch(() => { /* the local copy, or the defaults, stay */ });
    const onPageHide = () => flush(true);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      cancelled = true;
      window.removeEventListener("pagehide", onPageHide);
      flush(true);
    };
  }, [flush]);

  const update = useCallback((change: (current: StoredAutoOrderTargets) => StoredAutoOrderTargets) => {
    const current = storedRef.current;
    const next = change(current);
    if (next === current) return;
    editedRef.current = true;
    storedRef.current = next;
    setStored(next);
    try {
      window.localStorage.setItem(AUTO_ORDER_TARGETS_KEY, JSON.stringify(next));
    } catch { /* storage full or blocked: the server copy still saves */ }
    pendingRef.current = next;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => flush(), SAVE_DELAY_MS);
  }, [flush]);

  const setSettings = useCallback((change: (current: TargetTierSettings) => TargetTierSettings) => {
    update((current) => {
      const settings = change(current.settings);
      return settings === current.settings ? current : { ...current, settings };
    });
  }, [update]);

  const savePlan = useCallback((name: string) => update((current) => withSavedPlan(current, name)), [update]);
  const deletePlan = useCallback((name: string) => update((current) => withoutSavedPlan(current, name)), [update]);
  const loadPlan = useCallback((name: string) => {
    update((current) => {
      const plan = current.plans.find((item) => item.name === name);
      return plan ? { ...current, settings: plan.settings } : current;
    });
  }, [update]);

  return { settings: stored.settings, plans: stored.plans, saveFailed, setSettings, savePlan, deletePlan, loadPlan };
}
