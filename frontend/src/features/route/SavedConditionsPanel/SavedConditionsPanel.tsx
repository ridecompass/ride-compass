"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { List } from "@/components/ui/List/List";
import { Button } from "@/components/ui/Button/Button";
import { ConfirmDialog, DialogContent, DialogRoot } from "@/components/ui/Dialog/Dialog";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { DeleteSavedIcon, SaveConditionsIcon } from "@/components/ui/icons/lucideIcons";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { Input } from "@/components/ui/Input/Input";
import { textVariants } from "@/components/ui/Text/Text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { cn } from "@/lib/cn";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import {
  describeCourse,
  originDescription,
  type CourseConditions,
  type SavedCondition,
} from "@/features/route/savedConditions";

interface SaveConditionsButtonProps {
  /** 保存したコース（同じ名前があれば上書きと出す）。 */
  saved: SavedCondition[];
  /** いまのコース（出発地を除く）。保存の前に、何が保存されるかを並べる。 */
  current: CourseConditions;
  /** 名前の欄に最初から入れておく仮の名前（いまのコースから作る）。 */
  suggestedName: string;
  /** 出発地を地図で置いたか（置いていれば、出発地を固定して保存するのが既定）。 */
  originManual: boolean;
  /** 出発地が分かっているか（分からない間は固定できない）。 */
  originLocated: boolean;
  onSave: (name: string, fixOrigin: boolean) => void;
}

interface SavedConditionsPanelProps {
  /** 保存したコース。 */
  saved: SavedCondition[];
  onRecall: (entry: SavedCondition) => void;
  onRemove: (name: string) => void;
}

function DescriptionRows({ rows }: { rows: [term: string, detail: React.ReactNode][] }) {
  return (
    <dl className="text-body grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      {rows.map(([term, detail]) => (
        <div key={term} className="contents">
          <dt className="text-muted">{term}</dt>
          <dd className="m-0 min-w-0">{detail}</dd>
        </div>
      ))}
    </dl>
  );
}

// 「保存済み」タブの先頭の行の、いまのコースを保存するボタン。何を保存するか（負荷と道路は含まない）を行の文で示し、押すと窓で
// 残るもの（コース・出発地の扱い）を並べてから名前を付けて保存する。
export function SaveConditionsButton({
  saved,
  current,
  suggestedName,
  originManual,
  originLocated,
  onSave,
}: SaveConditionsButtonProps) {
  const t = useTranslations("route.savedConditions");
  const tTabs = useTranslations("route.settingsTabs");
  const summaryId = useId();
  // 手で書き換えるまでは、いまのコースから作る仮の名前を出す（コースを変えると名前の案も変わる）。
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const name = nameDraft ?? suggestedName;
  const overwriting = saved.some((entry) => entry.name === (name.trim() || suggestedName));
  // 選ぶまでは、出発地を地図で置いたかで決める（触らなければ、地図で置いた地点は固定・現在地は呼び出した時の現在地）。
  const [fixOriginDraft, setFixOriginDraft] = useState<boolean | null>(null);
  const fixOrigin = originLocated && (fixOriginDraft ?? originManual);
  // 窓を開いているか。保存すると閉じる。
  const [saving, setSaving] = useState(false);
  const notSaved = { weights: tTabs("weights"), road: MAP_OVERLAY_GROUP_LABELS.road };

  return (
    <>
      <Button
        size="md"
        className="w-full justify-start gap-2 py-2 text-left whitespace-normal"
        aria-label={t("save")}
        aria-describedby={summaryId}
        aria-haspopup="dialog"
        aria-expanded={saving}
        usage={t("saveUsage", notSaved)}
        onClick={() => setSaving(true)}
      >
        <SaveConditionsIcon />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-bold">{t("save")}</span>
          <span id={summaryId} className={textVariants({ variant: "hint" })}>
            {t("saveSummary", notSaved)}
          </span>
        </span>
      </Button>
      <DialogRoot open={saving} onOpenChange={setSaving}>
        <DialogContent title={t("save")}>
          <div className="flex flex-col gap-2">
            <DescriptionRows
              rows={[
                [t("course"), describeCourse(current)],
                [
                  t("origin"),
                  <ToggleGroup
                    usage={t("originChoiceUsage")}
                    key="origin"
                    aria-label={t("originChoice")}
                    value={fixOrigin ? "fixed" : "current"}
                    onValueChange={(value) => setFixOriginDraft(value === "fixed")}
                  >
                    <ToggleGroupItem value="current" usage={t("originCurrentUsage")}>
                      {originDescription(false)}
                    </ToggleGroupItem>
                    <ToggleGroupItem value="fixed" disabled={!originLocated} usage={t("originFixUsage")}>
                      {t("originFix")}
                    </ToggleGroupItem>
                  </ToggleGroup>,
                ],
              ]}
            />
            <p className={textVariants({ variant: "hint" })}>{t("notSaved", notSaved)}</p>
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                onSave(name, fixOrigin);
                setNameDraft(null);
                setFixOriginDraft(null);
                setSaving(false);
              }}
            >
              <Input
                aria-label={t("name")}
                className="min-w-0 flex-auto"
                value={name}
                onChange={(event) => setNameDraft(event.target.value)}
                data-usage={t("nameUsage")}
              />
              <Button type="submit" className="flex-none" usage={t("submitUsage")}>
                {t("submit", { overwriting: String(overwriting) })}
              </Button>
            </form>
          </div>
        </DialogContent>
      </DialogRoot>
    </>
  );
}

// 「保存済み」タブの、保存したコースの一覧。行の名前を押すと窓で中身を見せ、「適用」で「基本」タブの値と地図のピンが入れ替わる
// （負荷と道路は変えない）。生成はいつもの「ルート生成」で行う（入れ替えたあとに値を確かめたり少し変えたりできる）。行の右の
// 「削除」は、名前を付けて作ったものなので確かめてから消す（docs/modules/frontend/frontend-design-system.md「5. 意図的に作らない・統合しないもの」）。
export default function SavedConditionsPanel({ saved, onRecall, onRemove }: SavedConditionsPanelProps) {
  const t = useTranslations("route.savedConditions");
  const tList = useTranslations("route.savedList");
  const tTabs = useTranslations("route.settingsTabs");
  const tCommon = useTranslations("common");
  const tRoute = useTranslations("route");
  // 名前を押したコース。確認の窓で中身を見せ、「適用」を押すまで入れ替えない。
  const [recalling, setRecalling] = useState<SavedCondition | null>(null);
  const [recalled, setRecalled] = useState<SavedCondition | null>(null);
  const [removing, setRemoving] = useState<SavedCondition | null>(null);
  // 文が名指す札の名前。
  const tabNames = { weights: tTabs("weights"), road: MAP_OVERLAY_GROUP_LABELS.road, basic: tTabs("generate") };

  return (
    <div className="flex flex-col gap-3">
      {/* 知らせの行は読み上げが変化を拾えるよう常に置き、空のときは場所を取らない（一覧の上に空白を作らない）。 */}
      <p role="status" className={cn("empty:sr-only", textVariants({ variant: "hint" }))}>
        {recalled !== null && saved.some((entry) => entry.name === recalled.name)
          ? t("recalled", { name: recalled.name })
          : null}
      </p>

      {saved.length === 0 ? (
        <p className={textVariants({ variant: "hint" })}>
          {tList("empty", { noun: t("noun") })}
          <InfoPopover triggerAriaLabel={tList("howToSave", { noun: t("noun") })} triggerClassName="ml-1 align-middle">
            <GuideText text={t("howToSave", { save: t("save"), ...tabNames })} />
          </InfoPopover>
        </p>
      ) : (
        <List aria-label={t("storedName")}>
          {saved.map((entry) => (
            <li key={entry.name} className="flex items-center gap-1">
              <Button
                variant="ghost"
                className="min-w-0 flex-auto justify-start text-foreground"
                aria-label={t("recall", { name: entry.name })}
                aria-haspopup="dialog"
                aria-expanded={recalling?.name === entry.name}
                usage={t("recallUsage", {
                  apply: t("apply"),
                  generate: tRoute("generate.name"),
                  ...tabNames,
                })}
                onClick={() => setRecalling(entry)}
              >
                <span className="truncate font-bold">{entry.name}</span>
              </Button>
              <Button
                usage={tList("removeUsage")}
                variant="ghost"
                aria-label={tList("remove", { name: entry.name })}
                aria-haspopup="dialog"
                aria-expanded={removing?.name === entry.name}
                onClick={() => setRemoving(entry)}
              >
                <DeleteSavedIcon />
                {tList("removeLabel")}
              </Button>
            </li>
          ))}
        </List>
      )}
      <ConfirmDialog
        open={removing !== null}
        title={tList("removeTitle", { name: removing?.name ?? "" })}
        confirmLabel={tList("removeConfirm")}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing === null) return;
          setRemoving(null);
          onRemove(removing.name);
        }}
      >
        {tList("irreversible", { noun: t("noun") })}
      </ConfirmDialog>
      <DialogRoot
        open={recalling !== null}
        onOpenChange={(open) => {
          if (!open) setRecalling(null);
        }}
      >
        {recalling !== null && (
          <DialogContent title={t("recallTitle", { name: recalling.name })}>
            <DescriptionRows
              rows={[
                [t("course"), describeCourse(recalling)],
                [t("origin"), originDescription(recalling.origin !== null)],
              ]}
            />
            <p className={cn("mt-2", textVariants({ variant: "hint" }))}>{t("notChanged", tabNames)}</p>
            <div className="mt-3 flex justify-end gap-2">
              <Button usage={t("cancelUsage")} onClick={() => setRecalling(null)}>
                {tCommon("cancel")}
              </Button>
              <Button
                usage={t("applyUsage", tabNames)}
                variant="primary"
                onClick={() => {
                  onRecall(recalling);
                  setRecalled(recalling);
                  setRecalling(null);
                }}
              >
                {t("apply")}
              </Button>
            </div>
          </DialogContent>
        )}
      </DialogRoot>
    </div>
  );
}
