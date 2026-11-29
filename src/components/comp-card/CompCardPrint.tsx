"use client";

import { useTranslations } from "next-intl";
import type { CompCardData } from "@/store/demo-state";
import type { CompCardTemplate } from "@/lib/cms/types";
import type { CourseCard } from "@/lib/comp-card-courses";
import { shownSections } from "@/lib/comp-card-courses";
import { CourseSectionsView } from "./CourseSectionsView";

export function CompCardPrint({
  courseTitle,
  courseTitleLang,
  dateStr,
  scenarioSummary,
  scenarioLang,
  compCard,
  template,
  courses = [],
  includeQuiz = false,
}: {
  courseTitle: string;
  /** The title's language when it isn't the page's (D90), as the form marks it. */
  courseTitleLang?: string;
  dateStr: string;
  scenarioSummary: string;
  /** The scenario's choices' language when it isn't the page's (D90). */
  scenarioLang?: string;
  compCard: CompCardData;
  /** Same template the form uses, so the printout stays consistent. */
  template?: CompCardTemplate;
  /** D120: the course part, as saved; quiz scores only when the learner ticked to include them. */
  courses?: readonly CourseCard[];
  includeQuiz?: boolean;
}) {
  const t = useTranslations("compCard");
  const tCommon = useTranslations("common");

  // Mirror the form: honour the editor's wording, order and hidden fields.
  const tpl = template?.fields;
  const field = (key: string) => tpl?.find((f) => f.key === key);
  const shown = (key: string) => (tpl ? Boolean(field(key)) : true);
  const labelFor = (key: string, fallback: string) =>
    field(key)?.label ?? fallback;
  const textKeys = tpl
    ? tpl.filter((f) => f.kind !== "confidence").map((f) => f.key)
    : ["wentWell", "difficult", "improve", "behaviour"];
  const textValue: Record<string, string> = {
    wentWell: compCard.wentWell,
    difficult: compCard.difficult,
    improve: compCard.improve,
    behaviour: compCard.behaviour,
  };
  const defaultLabel: Record<string, string> = {
    wentWell: t("fieldWentWell"),
    difficult: t("fieldDifficult"),
    improve: t("fieldImprove"),
    behaviour: t("fieldBehaviour"),
  };

  return (
    <div id="comp-card-print" aria-hidden="true">
      <div
        style={{
          fontFamily:
            "Inter, system-ui, -apple-system, sans-serif",
          maxWidth: "640px",
          margin: "0 auto",
          padding: "40px 32px",
          color: "#2e2e3d",
          background: "#fff",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            borderBottom: "3px solid #cad12c",
            paddingBottom: "12px",
            marginBottom: "20px",
          }}
        >
          <div>
            <p
              style={{
                fontSize: "10px",
                letterSpacing: "0.12em",
                color: "#7467ae",
                fontWeight: 700,
                textTransform: "uppercase",
                margin: 0,
              }}
            >
              SEQ Elevate · Comp Card
            </p>
            <h1
              style={{
                fontSize: "22px",
                fontWeight: 700,
                margin: "4px 0 0",
                color: "#2e2e3d",
              }}
            >
              {t("title")}
            </h1>
          </div>
          <div style={{ textAlign: "right", fontSize: "11px", color: "#4d4d66" }}>
            <p style={{ margin: 0 }}>{tCommon("appName")}</p>
            <p style={{ margin: 0 }}>{dateStr}</p>
          </div>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: "16px",
            marginBottom: "16px",
          }}
        >
          <div>
            <p style={tinyLabel}>{t("courseLabel")}</p>
            <p style={fieldVal} lang={courseTitleLang}>
              {courseTitle}
            </p>
          </div>
          <div>
            <p style={tinyLabel}>{t("dateLabel")}</p>
            <p style={fieldVal}>{dateStr}</p>
          </div>
        </div>

        <FieldRow label={t("fieldScenario")} value={scenarioSummary} lang={scenarioLang} />
        {textKeys.map((key) =>
          key in textValue ? (
            <FieldRow
              key={key}
              label={labelFor(key, defaultLabel[key] ?? key)}
              value={textValue[key] || "—"}
            />
          ) : null
        )}

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: "16px",
            marginTop: "8px",
            paddingTop: "12px",
            borderTop: "1px solid #e4e4e8",
          }}
        >
          <div style={{ display: shown("confidence") ? undefined : "none" }}>
            <p style={tinyLabel}>{labelFor("confidence", t("fieldConfidence"))}</p>
            <div style={{ display: "flex", gap: "4px", marginTop: "4px" }}>
              {[1, 2, 3, 4, 5].map((n) => (
                <span
                  key={n}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: "22px",
                    height: "22px",
                    fontSize: "11px",
                    fontWeight: 600,
                    borderRadius: "4px",
                    border: "1px solid #d4d4dc",
                    background: compCard.confidence >= n ? "#7467ae" : "#fff",
                    color: compCard.confidence >= n ? "#fff" : "#4d4d66",
                  }}
                >
                  {n}
                </span>
              ))}
            </div>
          </div>
          <div>
            <p style={tinyLabel}>{t("privacyLabel")}</p>
            <p style={{ ...fieldVal, fontSize: "12px" }}>
              {compCard.sharing === "facilitators" && compCard.organisationName
                ? t("sharing.facilitators", { organisation: compCard.organisationName })
                : t("sharing.onlyMe")}
            </p>
          </div>
        </div>

        {courses.some((c) => shownSections(c, { quiz: includeQuiz }).length > 0) ? (
          <div style={{ marginTop: "24px", paddingTop: "16px", borderTop: "1px solid #e4e4e8", fontSize: "12px" }}>
            <p style={tinyLabel}>{t("courses.heading")}</p>
            <div style={{ marginTop: "8px" }}>
              <CourseSectionsView courses={courses} includeQuiz={includeQuiz} />
            </div>
          </div>
        ) : null}

        <div
          style={{
            marginTop: "32px",
            paddingTop: "16px",
            borderTop: "1px solid #e4e4e8",
            fontSize: "10px",
            color: "#4d4d66",
            display: "flex",
            justifyContent: "space-between",
          }}
        >
          <span>{t("printMadeBy")}</span>
          <span>{t("printBelongs")}</span>
        </div>
      </div>
    </div>
  );
}

const tinyLabel: React.CSSProperties = {
  fontSize: "9px",
  letterSpacing: "0.12em",
  textTransform: "uppercase",
  fontWeight: 700,
  color: "#4d4d66",
  margin: 0,
};

const fieldVal: React.CSSProperties = {
  fontSize: "13px",
  margin: "2px 0 0",
  lineHeight: 1.5,
  whiteSpace: "pre-wrap",
};

function FieldRow({ label, value, lang }: { label: string; value: string; lang?: string }) {
  return (
    <div style={{ marginBottom: "14px" }}>
      <p style={tinyLabel}>{label}</p>
      <p style={fieldVal} lang={lang}>
        {value}
      </p>
    </div>
  );
}
