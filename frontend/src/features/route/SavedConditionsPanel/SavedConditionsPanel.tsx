"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { DialogContent, DialogRoot } from "@/components/ui/Dialog/Dialog";
import { RecallSavedIcon, SaveConditionsIcon } from "@/components/ui/icons/lucideIcons";
import { Input } from "@/components/ui/Input/Input";
import { textVariants } from "@/components/ui/Text/Text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { cn } from "@/lib/cn";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import {
  describeConditions,
  originDescription,
  type GenerationConditionsSnapshot,
  type SavedCondition,
} from "@/features/route/savedConditions";
import SavedList from "@/features/route/SavedList/SavedList";
import { useClientConfig } from "@/hooks/useClientConfig";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";

interface SaveConditionsButtonProps {
  /** 保存した設定（同じ名前があれば上書きと出す）。 */
  saved: SavedCondition[];
  /** いまの設定（出発地を除く）。保存の前に、何が保存されるかを並べる。 */
  current: GenerationConditionsSnapshot;
  /** 名前の欄に最初から入れておく仮の名前（いまの条件から作る）。 */
  suggestedName: string;
  /** 出発地を地図で置いたか（置いていれば、出発地を固定して保存するのが既定）。 */
  originManual: boolean;
  /** 出発地が分かっているか（分からない間は固定できない）。 */
  originLocated: boolean;
  onSave: (name: string, fixOrigin: boolean) => void;
}

interface SavedConditionsPanelProps {
  /** 保存した設定。 */
  saved: SavedCondition[];
  onRecall: (entry: SavedCondition) => void;
  onRemove: (name: string) => void;
}

function DescriptionRows({ rows }: { rows: [term: string, detail: React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[length:var(--font-size-sm)]">
      {rows.map(([term, detail]) => (
        <div key={term} className="contents">
          <dt className="text-[var(--color-muted)]">{term}</dt>
          <dd className="m-0 min-w-0">{detail}</dd>
        </div>
      ))}
    </dl>
  );
}

// 「保存」タブの、いまの設定を保存するアイコン。押すと窓で、残るもの（条件・出発地の扱い・重みの割合・除外）だけを
// 並べてから名前を付けて保存する（残らないものや重みを変えたかは書かない）。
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
  const catalog = useClientConfig();
  const costCatalog = useCostAxisCatalog();
  // 手で書き換えるまでは、いまの条件から作る仮の名前を出す（条件を変えると名前の案も変わる）。
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const name = nameDraft ?? suggestedName;
  const overwriting = saved.some((entry) => entry.name === (name.trim() || suggestedName));
  // 選ぶまでは、出発地を地図で置いたかで決める（触らなければ、地図で置いた地点は固定・現在地は呼び出した時の現在地）。
  const [fixOriginDraft, setFixOriginDraft] = useState<boolean | null>(null);
  const fixOrigin = originLocated && (fixOriginDraft ?? originManual);
  // 窓を開いているか。保存すると閉じる。
  const [saving, setSaving] = useState(false);
  // 窓を開くまで読まないが、パネルはページと一緒に描き直されるので、条件が変わったときだけ組む。
  const currentDescription = useMemo(
    () => describeConditions(current, catalog, costCatalog),
    [current, catalog, costCatalog],
  );

  return (
    <>
      <Button
        size="panelIcon"
        aria-label={t("save")}
        aria-haspopup="dialog"
        aria-expanded={saving}
        usage={t("saveUsage", { road: MAP_OVERLAY_GROUP_LABELS.road })}
        onClick={() => setSaving(true)}
      >
        <SaveConditionsIcon size={18} />
      </Button>
      <DialogRoot open={saving} onOpenChange={setSaving}>
        <DialogContent title={t("save")}>
          <div className="flex flex-col gap-2">
            <DescriptionRows
              rows={[
                [tTabs("generate"), currentDescription.route],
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
                [tTabs("weights"), currentDescription.costPreference],
                [MAP_OVERLAY_GROUP_LABELS.road, currentDescription.exclusions],
              ]}
            />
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
              <Button type="submit" size="sm" className="flex-none" usage={t("submitUsage")}>
                {t("submit", { overwriting: String(overwriting) })}
              </Button>
            </form>
          </div>
        </DialogContent>
      </DialogRoot>
    </>
  );
}

// 「ルート設定」区分の「保存」タブの「設定」。保存した設定の一覧（呼び出す・消す）を置く（保存のボタンは中のタブの行の右）。
// 一覧の行は名前とアイコンの操作だけで、呼び出すと窓で中身を見せ、「反映する」で各タブの値と地図のピンが入れ替わる。
// 生成はいつもの「ルート生成」で行う（入れ替えたあとに値を確かめたり少し変えたりできる）。
export default function SavedConditionsPanel({ saved, onRecall, onRemove }: SavedConditionsPanelProps) {
  const t = useTranslations("route");
  const tCommon = useTranslations("common");
  const catalog = useClientConfig();
  const costCatalog = useCostAxisCatalog();
  // 呼び出すを押した設定。確認の窓で中身を見せ、「反映する」を押すまで入れ替えない。
  const [recalling, setRecalling] = useState<SavedCondition | null>(null);
  const [recalled, setRecalled] = useState<SavedCondition | null>(null);
  const recallingDescription = recalling && describeConditions(recalling, catalog, costCatalog);

  return (
    <div className="flex flex-col gap-3">
      {/* 知らせの行は読み上げが変化を拾えるよう常に置き、空のときは場所を取らない（一覧の上に空白を作らない）。 */}
      <p role="status" className={cn("empty:sr-only", textVariants({ variant: "hint" }))}>
        {recalled !== null && saved.some((entry) => entry.name === recalled.name)
          ? t("savedConditions.recalled", { name: recalled.name })
          : null}
      </p>

      <SavedList
        items={saved}
        noun={t("savedConditions.noun")}
        howToSave={t("savedConditions.howToSave", {
          save: t("savedConditions.save"),
          road: MAP_OVERLAY_GROUP_LABELS.road,
        })}
        renderMain={(entry) => <span className="min-w-0 flex-auto truncate font-semibold">{entry.name}</span>}
        renderActions={(entry) => (
          <Button
            size="panelIcon"
            aria-label={t("savedList.recall", { name: entry.name })}
            aria-haspopup="dialog"
            aria-expanded={recalling?.name === entry.name}
            usage={t("savedConditions.recallUsage")}
            onClick={() => setRecalling(entry)}
          >
            <RecallSavedIcon size={18} />
          </Button>
        )}
        onRemove={(entry) => onRemove(entry.name)}
        confirmRemove
      />
      <DialogRoot
        open={recalling !== null}
        onOpenChange={(open) => {
          if (!open) setRecalling(null);
        }}
      >
        {recalling !== null && recallingDescription !== null && (
          <DialogContent title={t("savedConditions.recallTitle", { name: recalling.name })}>
            <DescriptionRows
              rows={[
                [t("settingsTabs.generate"), recallingDescription.route],
                [t("savedConditions.origin"), originDescription(recalling.origin !== null)],
                [t("settingsTabs.weights"), recallingDescription.costPreference],
                [MAP_OVERLAY_GROUP_LABELS.road, recallingDescription.exclusions],
              ]}
            />
            <div className="mt-3 flex justify-end gap-2">
              <Button usage={t("savedConditions.cancelUsage")} size="sm" onClick={() => setRecalling(null)}>
                {tCommon("cancel")}
              </Button>
              <Button
                usage={t("savedConditions.applyUsage")}
                variant="primary"
                size="sm"
                onClick={() => {
                  onRecall(recalling);
                  setRecalled(recalling);
                  setRecalling(null);
                }}
              >
                {t("savedConditions.apply")}
              </Button>
            </div>
          </DialogContent>
        )}
      </DialogRoot>
    </div>
  );
}
