"use client";

// The Sync History detail pane's reading of a job's `result`: every number
// with what it counts, and for the Workbench container push, why containers
// failed (the SKUs Workbench lacks, then anything else it said). The raw JSON
// stays available underneath for debugging.

import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";

type Pick = (ko: string, en: string) => string;
type Result = Record<string, unknown>;

type FieldSpec = { key: string; ko: string; en: string; koHelp: string; enHelp: string };

const STATS_FIELDS: FieldSpec[] = [
  {
    key: "inventoryUpserted",
    ko: "재고 갱신 SKU",
    en: "Inventory SKUs",
    koHelp: "창고별 재고 수량을 새로 받아 저장한 SKU 수",
    enHelp: "SKUs whose per-warehouse stock was refreshed",
  },
  {
    key: "linkSalesUpserted",
    ko: "판매 통계 SKU (Link)",
    en: "Sales stats SKUs (Link)",
    koHelp: "최근 98일 안에 주문이 있는 SKU의 West·FBA·East 90/60/30/15/7일 판매량을 Link 매핑 기준으로 계산해 저장한 수. 대시보드 Link 모드의 판매 컬럼입니다.",
    enHelp: "SKUs with orders in the last 98 days whose West/FBA/East 90/60/30/15/7-day sales were computed on the Link mapping. The dashboard's Link-mode sales columns.",
  },
  {
    key: "customSalesUpserted",
    ko: "판매 통계 SKU (Custom)",
    en: "Sales stats SKUs (Custom)",
    koHelp: "위와 같은 계산을 Custom 매핑 기준으로 한 수. 대시보드 Custom 모드의 판매 컬럼입니다.",
    enHelp: "The same on the Custom mapping. The dashboard's Custom-mode sales columns.",
  },
  {
    key: "velocityLinkUpserted",
    ko: "판매 스냅샷 행 (Link)",
    en: "Sales snapshot rows (Link)",
    koHelp: "Supabase 주문 데이터에서 받아 Link 판매 스냅샷에 저장한 행 수 (SKU × 날짜 × 채널). 위 판매 통계의 원천 데이터입니다.",
    enHelp: "Rows pulled from Supabase orders into the Link sales snapshot (SKU × date × channel); the source of the sales stats.",
  },
  {
    key: "velocityCustomUpserted",
    ko: "판매 스냅샷 행 (Custom)",
    en: "Sales snapshot rows (Custom)",
    koHelp: "같은 것의 Custom 버전",
    enHelp: "The same for Custom",
  },
  {
    key: "productsBackfilled",
    ko: "SKU 마스터 추가",
    en: "SKUs added to SKU Master",
    koHelp: "판매·재고 데이터에는 있지만 SKU 마스터에 없어서 새로 추가한 SKU 수",
    enHelp: "SKUs seen in sales or stock data that SKU Master lacked, now added",
  },
  {
    key: "statsRowsAdded",
    ko: "재고·판매 없는 Active SKU 추가",
    en: "Active SKUs with no stock or sales added",
    koHelp: "SKU 마스터에서 Active지만 재고도 판매도 없어 대시보드에 없던 SKU 수. 이번 Sync부터 재고 0, 판매 0으로 표시됩니다.",
    enHelp: "SKUs Active in SKU Master that had neither stock nor sales and so were not on the dashboard. They show from this Sync on, with zero stock and zero sales.",
  },
  {
    key: "stockCleared",
    ko: "재고 0으로 정리",
    en: "Stock set to 0",
    koHelp: "Workbench 재고에 없어서 재고를 0으로 바꾼 SKU 수. Workbench에 마스터 상품이 없는 SKU입니다.",
    enHelp: "SKUs Workbench's stock does not list, whose stock was set to 0: ones Workbench has no master product for.",
  },
];

function stockSourceText(result: Result, pick: Pick): { value: string; help: string } | null {
  if (result.stockSource === "workbench") {
    return {
      value: "Workbench",
      help: pick("이번 Sync의 재고는 Workbench에서 읽었습니다 (on hand에서 판매불가 수량을 뺀 값).", "This Sync read stock from Workbench: on hand less unsellable."),
    };
  }
  if (result.stockSource === "feed") {
    return {
      value: pick("기존 피드", "ShipHero feed"),
      help: pick("서버 설정(STOCK_SOURCE=feed)에 따라 이번 Sync의 재고는 기존 ShipHero 피드에서 읽었습니다.", "The server is set to STOCK_SOURCE=feed, so this Sync read stock from the ShipHero feed."),
    };
  }
  if (result.stockSource === "kept") {
    return {
      value: pick("이전 값 유지", "Kept as it was"),
      help: pick(
        `Workbench 재고를 읽지 못해 이번 Sync는 재고를 바꾸지 않았습니다: ${String(result.stockKeptReason ?? "")}`,
        `Workbench's stock could not be read, so this Sync left the stock as it was: ${String(result.stockKeptReason ?? "")}`,
      ),
    };
  }
  return null;
}

const PUSH_COUNT_FIELDS: FieldSpec[] = [
  { key: "considered", ko: "전송 대상", en: "Eligible", koHelp: "최종·선적·완료 상태인 Demand Pilot 컨테이너", enHelp: "Demand Pilot containers that are Final, Shipped or Complete" },
  { key: "created", ko: "신규", en: "Created", koHelp: "Workbench에 새로 만든 컨테이너", enHelp: "New in Workbench" },
  { key: "updated", ko: "변경", en: "Updated", koHelp: "상태·창고·ETA·SKU 수량이 바뀌어 갱신한 컨테이너", enHelp: "Status, warehouse, ETAs or SKU quantities changed" },
  { key: "unchanged", ko: "동일", en: "Unchanged", koHelp: "Workbench와 내용이 같아 바뀐 것이 없는 컨테이너", enHelp: "Already identical in Workbench" },
  { key: "failed", ko: "실패", en: "Failed", koHelp: "Workbench가 거부해 저장되지 않은 컨테이너", enHelp: "Rejected by Workbench; not saved" },
  { key: "skipped", ko: "제외", en: "Not sent", koHelp: "Demand Pilot 데이터 문제로 보내지 않은 컨테이너", enHelp: "Not sent because of Demand Pilot data" },
];

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function skipReasonLabel(reason: string, pick: Pick): string {
  if (reason === "no destination warehouse") return pick("Demand Pilot에 도착 창고가 비어 있음", "No destination warehouse in Demand Pilot");
  const warehouse = /^warehouse (.+) not found in Workbench$/.exec(reason);
  if (warehouse) return pick(`Workbench에 창고 ${warehouse[1]} 없음`, `Warehouse ${warehouse[1]} is not in Workbench`);
  const tooMany = /^more than (\d+) SKUs in one container$/.exec(reason);
  if (tooMany) return pick(`한 컨테이너에 SKU ${tooMany[1]}개 초과`, `More than ${tooMany[1]} SKUs in one container`);
  return reason;
}

function pushStatusText(status: unknown, pick: Pick): { label: string; help: string; tone: string } {
  switch (status) {
    case "succeeded":
      return {
        label: pick("모두 반영됨", "All applied"),
        help: pick("보낸 컨테이너가 모두 Workbench에 저장됐거나 이미 같은 내용입니다.", "Every container sent is saved in Workbench or already matched it."),
        tone: "border-emerald-200 bg-emerald-50 text-emerald-800",
      };
    case "partial":
      return {
        label: pick("일부 실패", "Partly failed"),
        help: pick("일부 컨테이너가 거부됐습니다. 거부된 컨테이너는 저장되지 않았고, 나머지는 정상 반영됐습니다.", "Some containers were rejected and not saved; the rest were applied."),
        tone: "border-amber-200 bg-amber-50 text-amber-800",
      };
    case "failed":
      return {
        label: pick("실패", "Failed"),
        help: pick("Workbench에 저장된 컨테이너가 없습니다.", "No container was saved in Workbench."),
        tone: "border-red-200 bg-red-50 text-red-800",
      };
    default:
      return {
        label: pick("전송 안 함", "Not sent"),
        help: pick("이번 Sync에서는 Workbench로 보내지 않았습니다.", "This Sync did not push to Workbench."),
        tone: "border-[#d8d5ce] bg-white text-[#57534e]",
      };
  }
}

function FieldRow({ label, value, help }: { label: string; value: string; help: string }) {
  return (
    <div className="border-b border-[#ece9e2] py-2 last:border-b-0">
      <div className="flex items-baseline justify-between gap-3">
        <dt className="font-semibold text-[#1a1917]">{label}</dt>
        <dd className="font-mono tabular-nums text-[#1a1917]">{value}</dd>
      </div>
      <p className="mt-0.5 leading-5 text-muted-foreground">{help}</p>
    </div>
  );
}

function CopyButton({ text, pick }: { text: string; pick: Pick }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1_500);
        });
      }}
      className="inline-flex min-h-7 items-center gap-1 rounded border bg-white px-2 font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
    >
      {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
      {copied ? pick("복사됨", "Copied") : pick("목록 복사", "Copy list")}
    </button>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-md border bg-white p-3">
      <h4 className="mb-1 text-[13px] font-semibold text-[#1a1917]">{title}</h4>
      {children}
    </section>
  );
}

function WorkbenchPushDetails({ push, pick }: { push: Result; pick: Pick }) {
  const status = pushStatusText(push.status, pick);
  const skipReasons = push.skipReasons && typeof push.skipReasons === "object"
    ? Object.entries(push.skipReasons as Record<string, unknown>).filter((entry): entry is [string, number] => typeof entry[1] === "number")
    : [];
  const missingSkus = strings(push.missingSkus);
  const missingCount = num(push.missingSkuCount) ?? missingSkus.length;
  const failedContainers = Array.isArray(push.failedContainers)
    ? (push.failedContainers as Array<{ containerNumber?: unknown; missingSkuCount?: unknown; problems?: unknown }>)
    : [];
  const errors = strings(push.errors);
  const reason = typeof push.reason === "string" ? push.reason : null;
  const durationMs = num(push.durationMs);

  return (
    <Section title={pick("Workbench 컨테이너 전송", "Workbench container push")}>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className={`inline-flex rounded-full border px-2 py-0.5 font-semibold ${status.tone}`}>{status.label}</span>
        {typeof push.target === "string" ? <span className="font-mono text-muted-foreground">{push.target}</span> : null}
        {durationMs !== null ? <span className="text-muted-foreground">· {(durationMs / 1000).toFixed(1)}{pick("초", "s")}</span> : null}
      </div>
      <p className="mt-1.5 leading-5 text-muted-foreground">{status.help}</p>
      {reason ? (
        <p className="mt-1.5 leading-5 text-[#57534e]">
          {reason.includes("is not set")
            ? pick("Workbench 설정(WORKBENCH_API_URL / WORKBENCH_API_KEY)이 없어 건너뛰었습니다.", "Skipped: WORKBENCH_API_URL / WORKBENCH_API_KEY is not set.")
            : reason}
        </p>
      ) : null}

      {push.status !== "skipped" ? (
        <dl className="mt-2">
          {PUSH_COUNT_FIELDS.map((field) => {
            const value = num(push[field.key]);
            return value === null ? null : (
              <FieldRow key={field.key} label={pick(field.ko, field.en)} value={value.toLocaleString()} help={pick(field.koHelp, field.enHelp)} />
            );
          })}
        </dl>
      ) : null}

      {skipReasons.length > 0 ? (
        <div className="mt-3">
          <div className="font-semibold text-[#1a1917]">{pick("제외 사유", "Why containers were not sent")}</div>
          <ul className="mt-1 space-y-0.5">
            {skipReasons.map(([key, count]) => (
              <li key={key} className="flex justify-between gap-3">
                <span>{skipReasonLabel(key, pick)}</span>
                <span className="font-mono tabular-nums">{count.toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {missingCount > 0 ? (
        <div className="mt-3 rounded-md border border-amber-200 bg-amber-50/60 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-amber-900">
              {pick(`Workbench에 없는 SKU ${missingCount.toLocaleString()}개`, `${missingCount.toLocaleString()} SKUs not in Workbench`)}
            </div>
            {missingSkus.length > 0 ? <CopyButton text={missingSkus.join("\n")} pick={pick} /> : null}
          </div>
          <p className="mt-1 leading-5 text-amber-900/80">
            {pick(
              "이 SKU가 Workbench 마스터 상품에 없어서, 이 SKU가 실린 컨테이너가 거부됐습니다. Workbench에 등록하면 다음 Sync 때 반영됩니다.",
              "Workbench has no master product for these SKUs, so containers carrying them were rejected. Register them in Workbench and the next Sync applies those containers.",
            )}
          </p>
          {push.missingSkusComplete === false ? (
            <p className="mt-1 leading-5 text-amber-900">
              {pick(
                "일부 컨테이너는 Workbench가 문제를 50개까지만 알려줘서, 실제로 빠진 SKU가 더 있을 수 있습니다.",
                "Workbench lists at most 50 problems per container, so more SKUs may be missing than shown.",
              )}
            </p>
          ) : null}
          {missingCount > missingSkus.length ? (
            <p className="mt-1 leading-5 text-amber-900">
              {pick(`앞의 ${missingSkus.length.toLocaleString()}개만 저장했습니다.`, `Only the first ${missingSkus.length.toLocaleString()} are stored.`)}
            </p>
          ) : null}
          <pre className="mt-2 max-h-48 overflow-auto rounded border bg-white p-2 font-mono leading-5">{missingSkus.join("\n")}</pre>
        </div>
      ) : null}

      {failedContainers.length > 0 ? (
        <div className="mt-3">
          <div className="font-semibold text-[#1a1917]">
            {pick(`실패한 컨테이너 ${failedContainers.length.toLocaleString()}개`, `${failedContainers.length.toLocaleString()} failed containers`)}
          </div>
          <div className="mt-1 max-h-64 overflow-auto rounded border bg-white">
            <table className="w-full border-collapse text-left">
              <thead className="sticky top-0 bg-[#f8f7f3] text-[#57534e]">
                <tr>
                  <th className="px-2 py-1.5 font-semibold">{pick("컨테이너", "Container")}</th>
                  <th className="px-2 py-1.5 text-right font-semibold">{pick("없는 SKU", "Missing SKUs")}</th>
                  <th className="px-2 py-1.5 font-semibold">{pick("다른 사유", "Other problems")}</th>
                </tr>
              </thead>
              <tbody>
                {failedContainers.map((container, index) => (
                  <tr key={`${String(container.containerNumber)}-${index}`} className="border-t align-top">
                    <td className="whitespace-nowrap px-2 py-1.5 font-mono">{String(container.containerNumber ?? "—")}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{(num(container.missingSkuCount) ?? 0).toLocaleString()}</td>
                    <td className="px-2 py-1.5 break-words">{strings(container.problems).join(" · ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {errors.length > 0 ? (
        <div className="mt-3">
          <div className="font-semibold text-red-800">{pick("오류", "Errors")}</div>
          <ul className="mt-1 space-y-1">
            {errors.map((message, index) => (
              <li key={index} className="rounded border border-red-200 bg-red-50 p-2 break-words text-red-800">{message}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </Section>
  );
}

const SALES_RATE_COUNT_FIELDS = [
  { key: "considered", ko: "대상 SKU", en: "SKUs considered", koHelp: "판매율을 보낼 활성 SKU", enHelp: "Active SKUs with a sales rate to send" },
  { key: "sent", ko: "전송됨", en: "Sent", koHelp: "Workbench가 받아 저장한 판매율", enHelp: "Rates Workbench accepted" },
  { key: "changed", ko: "변경됨", en: "Changed", koHelp: "그중 Workbench에서 새로 생겼거나 값이 바뀐 판매율", enHelp: "Of those, the rates that were new or different in Workbench" },
  { key: "unknownSkuCount", ko: "Workbench에 없는 SKU", en: "Not in Workbench", koHelp: "Workbench 마스터 상품에 없어서 보내지 않은 SKU", enHelp: "No master product in Workbench; not sent" },
  { key: "draftSkuCount", ko: "Draft 상품 SKU", en: "Draft in Workbench", koHelp: "Workbench에서 아직 Draft라 보내지 않은 SKU. 활성화하면 다음 Sync 때 반영됩니다.", enHelp: "Still a draft in Workbench; not sent. Activate it and the next Sync applies it." },
  { key: "failed", ko: "실패", en: "Failed", koHelp: "다른 이유로 저장되지 않은 판매율", enHelp: "Rates not saved for another reason" },
] as const;

function salesRateStatusText(status: unknown, pick: Pick): { label: string; help: string; tone: string } {
  const base = pushStatusText(status, pick);
  switch (status) {
    case "succeeded":
      return { ...base, help: pick("Workbench가 받을 수 있는 판매율을 모두 저장했습니다.", "Every rate Workbench could take was saved.") };
    case "partial":
      return { ...base, help: pick("일부 판매율이 저장되지 않았습니다. 나머지는 정상 반영됐습니다.", "Some rates were not saved; the rest were applied.") };
    case "failed":
      return { ...base, help: pick("Workbench에 저장된 판매율이 없습니다.", "No rate was saved in Workbench.") };
    default:
      return { ...base, help: pick("이번 Sync에서는 판매율을 Workbench로 보내지 않았습니다.", "This Sync did not push sales rates to Workbench.") };
  }
}

/** The sales rate push: each active SKU's T.Avg current, sent after a successful refresh. */
function WorkbenchSalesRateDetails({ push, pick }: { push: Result; pick: Pick }) {
  const status = salesRateStatusText(push.status, pick);
  const notSentSkus = strings(push.notSentSkus);
  const notSentCount = (num(push.unknownSkuCount) ?? 0) + (num(push.draftSkuCount) ?? 0);
  const errors = strings(push.errors);
  const reason = typeof push.reason === "string" ? push.reason : null;
  const durationMs = num(push.durationMs);

  return (
    <Section title={pick("Workbench 판매율 전송", "Workbench sales rate push")}>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className={`inline-flex rounded-full border px-2 py-0.5 font-semibold ${status.tone}`}>{status.label}</span>
        {typeof push.target === "string" ? <span className="font-mono text-muted-foreground">{push.target}</span> : null}
        {durationMs !== null ? <span className="text-muted-foreground">· {(durationMs / 1000).toFixed(1)}{pick("초", "s")}</span> : null}
      </div>
      <p className="mt-1.5 leading-5 text-muted-foreground">{status.help}</p>
      {reason ? (
        <p className="mt-1.5 leading-5 text-[#57534e]">
          {reason.includes("is not set")
            ? pick("Workbench 설정(WORKBENCH_API_URL / WORKBENCH_API_KEY)이 없어 건너뛰었습니다.", "Skipped: WORKBENCH_API_URL / WORKBENCH_API_KEY is not set.")
            : reason}
        </p>
      ) : null}

      {push.status !== "skipped" ? (
        <dl className="mt-2">
          {SALES_RATE_COUNT_FIELDS.map((field) => {
            const value = num(push[field.key]);
            return value === null ? null : (
              <FieldRow key={field.key} label={pick(field.ko, field.en)} value={value.toLocaleString()} help={pick(field.koHelp, field.enHelp)} />
            );
          })}
        </dl>
      ) : null}

      {notSentSkus.length > 0 ? (
        <div className="mt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-[#1a1917]">
              {pick(`보내지 않은 SKU ${notSentCount.toLocaleString()}개`, `${notSentCount.toLocaleString()} SKUs not sent`)}
            </div>
            <CopyButton text={notSentSkus.join("\n")} pick={pick} />
          </div>
          {notSentCount > notSentSkus.length ? (
            <p className="mt-1 leading-5 text-muted-foreground">
              {pick(`앞의 ${notSentSkus.length.toLocaleString()}개만 저장했습니다.`, `Only the first ${notSentSkus.length.toLocaleString()} are stored.`)}
            </p>
          ) : null}
          <pre className="mt-2 max-h-48 overflow-auto rounded border bg-white p-2 font-mono leading-5">{notSentSkus.join("\n")}</pre>
        </div>
      ) : null}

      {errors.length > 0 ? (
        <ul className="mt-3 space-y-1 text-red-800">
          {errors.map((error) => <li key={error} className="break-words">{error}</li>)}
        </ul>
      ) : null}
    </Section>
  );
}

const SALES_HOLD_FIELDS = [
  { key: "fixedSizeSkus", ko: "Fixed Size SKU", en: "Fixed Size SKUs", koHelp: "SKU Master에서 Fixed Size로 표시된, 대시보드에 있는 SKU 수입니다.", enHelp: "SKUs on the dashboard that are ticked Fixed Size on SKU Master." },
  { key: "judged", ko: "오늘 판정", en: "Judged today", koHelp: "이번 Sync에서 판정한 SKU 수입니다. 판정은 하루 한 번이라, 오늘 이미 판정했으면 0입니다.", enHelp: "SKUs judged by this Sync. It happens once a day, so this is 0 when an earlier Sync today already did it." },
  { key: "held", ko: "세일즈 고정 중", en: "Sales held", koHelp: "품절 전 T.Avg current로 고정되어 있는 SKU 수입니다.", enHelp: "SKUs whose T.Avg current is held at the value from before they sold out." },
  { key: "started", ko: "새로 고정", en: "Newly held", koHelp: "이번 판정에서 재고 0이고 세일즈가 떨어져 고정이 시작된 SKU 수입니다.", enHelp: "SKUs that this judgement found out of stock with sales down, and started holding." },
  { key: "released", ko: "고정 해제", en: "Released", koHelp: "세일즈가 고정값 이상으로 회복되어 실제 세일즈로 돌아간 SKU 수입니다.", enHelp: "SKUs whose sales recovered to the held value and went back to their own sales." },
] as const;

function SalesHoldDetails({ hold, pick }: { hold: Result; pick: Pick }) {
  const error = typeof hold.error === "string" ? hold.error : null;
  return (
    <Section title={pick("Fixed Size 세일즈 고정", "Fixed Size sales hold")}>
      {error ? (
        <p className="break-words leading-5 text-red-800">
          {pick(`판정하지 못했습니다. 고정 상태는 이전 그대로입니다: ${error}`, `The judgement could not run. Holds stay as they were: ${error}`)}
        </p>
      ) : (
        <dl>
          {SALES_HOLD_FIELDS.map((field) => {
            const value = num(hold[field.key]);
            return value === null ? null : (
              <FieldRow key={field.key} label={pick(field.ko, field.en)} value={value.toLocaleString()} help={pick(field.koHelp, field.enHelp)} />
            );
          })}
        </dl>
      )}
    </Section>
  );
}

const WORKBENCH_PRODUCT_FIELDS: FieldSpec[] = [
  { key: "products", ko: "Workbench 마스터 상품", en: "Workbench master products", koHelp: "Workbench에 등록된 마스터 상품 수", enHelp: "Master products registered in Workbench" },
  { key: "added", ko: "SKU 마스터 추가", en: "Added to SKU Master", koHelp: "Workbench에는 있고 Demand Pilot에는 없어서 추가한 SKU", enHelp: "In Workbench and not yet in Demand Pilot" },
  { key: "statusChanged", ko: "상태 변경", en: "Status changed", koHelp: "Workbench의 상태에 맞춰 Active / Inactive, Hold / Discontinued를 바꾼 SKU", enHelp: "SKUs whose Active / Inactive or Hold / Discontinued was set to Workbench's status" },
  { key: "deactivated", ko: "Workbench에 없어 Inactive", en: "Inactive: not in Workbench", koHelp: "Workbench에 마스터 상품이 없어 Inactive로 바꾼 SKU. 삭제하지 않습니다.", enHelp: "SKUs set Inactive because Workbench has no master product for them. Nothing is deleted." },
  { key: "procurementChanged", ko: "CBM·MOQ·주문 배수 변경", en: "CBM / MOQ / order multiple changed", koHelp: "Workbench의 값에 맞춰 CBM, MOQ, 주문 배수를 바꾼 SKU. 이 값들은 Workbench에서 수정합니다.", enHelp: "SKUs whose CBM, MOQ or order multiple was set to Workbench's. They are edited in Workbench." },
];

// The SKU list and status taken from Workbench's master products
// (workbench-products/service.ts).
function WorkbenchProductDetails({ products, pick }: { products: Result; pick: Pick }) {
  const notDeactivated = typeof products.notDeactivated === "string" ? products.notDeactivated : null;
  const procurementError = typeof products.procurementError === "string" ? products.procurementError : null;
  return (
    <Section title={pick("SKU 목록·상태 (Workbench)", "SKU list and status (Workbench)")}>
      {products.status === "applied" ? (
        <dl>
          {WORKBENCH_PRODUCT_FIELDS.map((field) => {
            const value = num(products[field.key]);
            return value === null ? null : (
              <FieldRow key={field.key} label={pick(field.ko, field.en)} value={value.toLocaleString()} help={pick(field.koHelp, field.enHelp)} />
            );
          })}
          {notDeactivated ? (
            <FieldRow
              label={pick("Inactive 처리 안 함", "Not set Inactive")}
              value={pick("건너뜀", "Skipped")}
              help={pick(
                `Workbench에 없는 Active SKU가 너무 많아 목록이 잘린 것으로 보고 Inactive 처리를 하지 않았습니다: ${notDeactivated}`,
                `Too many Active SKUs were missing from Workbench's list, which reads as a list cut short, so none was set Inactive: ${notDeactivated}`,
              )}
            />
          ) : null}
          {procurementError ? (
            <FieldRow
              label={pick("CBM·MOQ·주문 배수", "CBM / MOQ / order multiple")}
              value={pick("읽지 못함", "Not read")}
              help={pick(
                `Workbench의 CBM, MOQ, 주문 배수를 읽지 못해 기존 값을 그대로 두었습니다: ${procurementError}`,
                `Workbench's CBM, MOQ and order multiple could not be read, so the SKUs keep the ones they had: ${procurementError}`,
              )}
            />
          ) : null}
        </dl>
      ) : (
        <p className="break-words leading-5 text-muted-foreground">
          {pick(
            "Workbench의 마스터 상품을 읽지 못해 SKU 목록과 상태를 그대로 두었습니다",
            "Workbench's master products could not be read, so the SKU list and status were left as they were",
          )}
          : {String(products.reason ?? products.error ?? "")}
        </p>
      )}
    </Section>
  );
}

// The feed's stock set against Workbench's (workbench-stock/service.ts).
// Recorded only: the Sync that made this job still wrote the feed's stock.
function StockComparisonDetails({ comparison, pick }: { comparison: Result; pick: Pick }) {
  const title = pick("재고 비교: 기존 피드와 Workbench", "Stock compared: the feed and Workbench");
  if (comparison.status !== "compared") {
    return (
      <Section title={title}>
        <p className="break-words leading-5 text-muted-foreground">
          {pick("비교하지 못했습니다", "Not compared")}: {String(comparison.reason ?? comparison.error ?? "")}
        </p>
      </Section>
    );
  }
  const count = (key: string) => (num(comparison[key]) ?? 0).toLocaleString();
  const differences = Array.isArray(comparison.differences) ? (comparison.differences as Result[]) : [];
  const feedOnly = Array.isArray(comparison.feedOnly) ? (comparison.feedOnly as Result[]) : [];
  const notCounted = Array.isArray(comparison.warehousesNotCounted) ? (comparison.warehousesNotCounted as Result[]) : [];
  const cell = "px-2 py-1 text-right font-mono tabular-nums";
  return (
    <Section title={title}>
      <p className="mb-1 leading-5 text-muted-foreground">
        {pick(
          "비교 기록입니다. 화면의 재고는 위 '재고 출처'의 값입니다. Workbench 재고는 on hand에서 판매불가 수량을 뺀 값입니다.",
          "A record of the comparison. The stock on screen is the Stock source's above. Workbench's stock is on hand less unsellable.",
        )}
      </p>
      <dl>
        <FieldRow
          label={pick("양쪽에 있는 SKU", "SKUs on both sides")}
          value={count("sharedSkus")}
          help={pick(`피드 ${count("feedSkus")}개, Workbench ${count("workbenchSkus")}개`, `Feed ${count("feedSkus")}, Workbench ${count("workbenchSkus")}`)}
        />
        <FieldRow
          label={pick("재고가 다른 SKU", "Stock differs")}
          value={`${count("stockDiffering")} (${count("stockUnits")})`}
          help={pick("양쪽에 있는 SKU 중 재고 수량이 다른 SKU 수와, 차이의 합계(개)", "Of the SKUs on both sides: how many differ in stock, and the units in all")}
        />
        <FieldRow
          label={pick("Available이 다른 SKU", "Available differs")}
          value={`${count("availableDiffering")} (${count("availableUnits")})`}
          help={pick("Available 수량이 다른 SKU 수와 차이의 합계", "SKUs whose available quantity differs, and the units in all")}
        />
        <FieldRow
          label={pick("Back order가 다른 SKU", "Back order differs")}
          value={`${count("backDiffering")} (${count("backUnits")})`}
          help={pick("Back order 수량이 다른 SKU 수와 차이의 합계", "SKUs whose back order quantity differs, and the units in all")}
        />
        <FieldRow
          label={pick("피드에만 있는 재고", "Stock only in the feed")}
          value={`${count("feedOnlyWithStock")} (${count("feedOnlyUnits")})`}
          help={pick(
            "Workbench에 마스터 상품이 없는 SKU의 재고입니다. 재고 출처가 Workbench일 때는 0으로 표시됩니다.",
            "Stock of SKUs Workbench has no master product for. It reads 0 while the stock source is Workbench.",
          )}
        />
        {notCounted.length > 0 ? (
          <FieldRow
            label={pick("계산에 없는 창고", "Warehouses not counted")}
            value={notCounted.map((row) => `${String(row.warehouse)} (${(num(row.on_hand) ?? 0).toLocaleString()})`).join(", ")}
            help={pick(
              "Workbench에 재고가 있지만 Demand Pilot의 어느 재고 컬럼에도 들어가지 않는 창고입니다.",
              "Workbench warehouses that hold stock and are in none of Demand Pilot's stock columns.",
            )}
          />
        ) : null}
      </dl>
      {differences.length > 0 ? (
        <details className="mt-2">
          <summary className="cursor-pointer font-semibold text-muted-foreground">
            {pick(`차이가 큰 SKU ${differences.length}개`, `The ${differences.length} largest differences`)}
          </summary>
          <div className="mt-2 max-h-72 overflow-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="px-2 py-1 font-medium">SKU</th>
                  <th className={cell}>{pick("재고 피드", "Stock feed")}</th>
                  <th className={cell}>Workbench</th>
                  <th className={cell}>{pick("Avail 피드", "Avail feed")}</th>
                  <th className={cell}>Workbench</th>
                  <th className={cell}>{pick("Back 피드", "Back feed")}</th>
                  <th className={cell}>Workbench</th>
                </tr>
              </thead>
              <tbody>
                {differences.map((row) => (
                  <tr key={String(row.sku)} className="border-b border-[#ece9e2] last:border-b-0">
                    <td className="px-2 py-1 font-mono">{String(row.sku)}</td>
                    <td className={cell}>{num(row.feedStock) ?? 0}</td>
                    <td className={cell}>{num(row.workbenchStock) ?? 0}</td>
                    <td className={cell}>{num(row.feedAvailable) ?? 0}</td>
                    <td className={cell}>{num(row.workbenchAvailable) ?? 0}</td>
                    <td className={cell}>{num(row.feedBack) ?? 0}</td>
                    <td className={cell}>{num(row.workbenchBack) ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
      {feedOnly.length > 0 ? (
        <details className="mt-2">
          <summary className="cursor-pointer font-semibold text-muted-foreground">
            {pick(`피드에만 재고가 있는 SKU ${feedOnly.length}개`, `${feedOnly.length} SKUs with stock only in the feed`)}
          </summary>
          <p className="mt-2 break-words font-mono leading-5">
            {feedOnly.map((row) => `${String(row.sku)} (${(num(row.stock) ?? 0).toLocaleString()})`).join(", ")}
          </p>
        </details>
      ) : null}
    </Section>
  );
}

export function SyncResultDetails({ result, pick }: { result: Result; pick: Pick }) {
  const statsRows = STATS_FIELDS.flatMap((field) => {
    const value = num(result[field.key]);
    return value === null ? [] : [{ ...field, value }];
  });
  const stale = result.velocitySnapshotStale;
  const stockSource = stockSourceText(result, pick);
  const push = result.workbench && typeof result.workbench === "object" ? (result.workbench as Result) : null;
  const salesRatePush = result.workbenchSalesRates && typeof result.workbenchSalesRates === "object"
    ? (result.workbenchSalesRates as Result)
    : null;
  const salesHold = result.salesHold && typeof result.salesHold === "object" ? (result.salesHold as Result) : null;
  const workbenchProducts = result.workbenchProducts && typeof result.workbenchProducts === "object"
    ? (result.workbenchProducts as Result)
    : null;
  const stockComparison = result.stockComparison && typeof result.stockComparison === "object"
    ? (result.stockComparison as Result)
    : null;

  return (
    <div className="grid gap-3">
      {statsRows.length > 0 || typeof stale === "boolean" ? (
        <Section title={pick("Demand Pilot 통계 갱신", "Demand Pilot stats refresh")}>
          <dl>
            {stockSource ? (
              <FieldRow label={pick("재고 출처", "Stock source")} value={stockSource.value} help={stockSource.help} />
            ) : null}
            {statsRows.map((row) => (
              <FieldRow key={row.key} label={pick(row.ko, row.en)} value={row.value.toLocaleString()} help={pick(row.koHelp, row.enHelp)} />
            ))}
            {typeof stale === "boolean" ? (
              <FieldRow
                label={pick("판매 스냅샷", "Sales snapshot")}
                value={stale ? pick("이전 것 사용", "Previous one used") : pick("최신", "Fresh")}
                help={stale
                  ? pick("다른 Velocity 동기화가 진행 중이라, 이번 Sync는 이전에 받아 둔 판매 스냅샷으로 계산했습니다.", "Another Velocity sync was running, so this Sync computed from the previously pulled sales snapshot.")
                  : pick("이번 Sync에서 판매 스냅샷을 최신으로 받아 계산했습니다.", "This Sync pulled a fresh sales snapshot before computing.")}
              />
            ) : null}
          </dl>
        </Section>
      ) : null}

      {workbenchProducts ? <WorkbenchProductDetails products={workbenchProducts} pick={pick} /> : null}
      {salesHold ? <SalesHoldDetails hold={salesHold} pick={pick} /> : null}
      {push ? <WorkbenchPushDetails push={push} pick={pick} /> : null}
      {salesRatePush ? <WorkbenchSalesRateDetails push={salesRatePush} pick={pick} /> : null}
      {stockComparison ? <StockComparisonDetails comparison={stockComparison} pick={pick} /> : null}

      <details className="rounded-md border bg-white p-3">
        <summary className="cursor-pointer font-semibold text-muted-foreground">{pick("원본 JSON", "Raw JSON")}</summary>
        <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono">{JSON.stringify(result, null, 2)}</pre>
      </details>
    </div>
  );
}
