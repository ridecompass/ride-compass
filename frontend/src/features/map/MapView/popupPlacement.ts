/** 画面の上の矩形（px。左上が原点）。 */
export interface ScreenBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * 小窓`popup`を見えている所`visible`の内側へ押し込めたときの左上。収まっていればそのまま、はみ出した辺は見えている所の辺に合わせ、
 * 見えている所より高ければ上に揃える。見えている所より幅が広ければ、横は地図の枠の内側`frame`（地図の上に重ねた部品の上も含む）へ
 * 押し込める——見えている所の左に揃えると、右が地図の外へ出て中身が切れる。`frame`より広ければ左に揃える。`keep`を渡すと、横は小窓の
 * 左右どちらかの端からその幅が、縦は上からその高さが見えている所に残ればよく、左・右・下へはその残りを超えて出てよい（上の辺はいつも
 * 見えている所に残す——つまむ上の帯が上にある）。
 * 見えている所が無い（描く前・隠れている地図）ならnull（呼ぶ側は動かさない）。
 */
export function popupInsideVisible(
  popup: ScreenBox,
  visible: ScreenBox,
  frame: { left: number; right: number },
  keep: { width: number; height: number } = { width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY },
): { left: number; top: number } | null {
  if (visible.right <= visible.left || visible.bottom <= visible.top) return null;
  const width = popup.right - popup.left;
  const keepWidth = Math.min(width, keep.width);
  const keepHeight = Math.min(popup.bottom - popup.top, keep.height);
  const across = keepWidth > visible.right - visible.left ? frame : visible;
  return {
    left: Math.max(across.left - (width - keepWidth), Math.min(popup.left, across.right - keepWidth)),
    top: Math.max(visible.top, Math.min(popup.top, visible.bottom - keepHeight)),
  };
}

/** 線の小窓の付け方: 線の頂点`index`に付け、`anchor`の側（MapLibre の Popup の向き。`top`なら点の下へ、`bottom`なら点の上へ出す）へ出す。 */
export interface PopupBesideLine {
  index: number;
  anchor: "top" | "bottom";
}

/**
 * 高さ`heightPx`の小窓を、画面の上の線`line`（頂点の位置）に重ねずに出す付け方。線の一番下の頂点の下（間`gapPx`）に収まればそこへ、
 * 収まらなければ一番上の頂点の上へ出す。どちらも見えている所`visible`に縦が収まらなければnull。小窓は付けた点の真下・真上に出て
 * 線の外側の帯に入るので、横に押し込めても線には重ならない。
 */
export function popupBesideLine(
  line: readonly { x: number; y: number }[],
  heightPx: number,
  visible: ScreenBox,
  gapPx: number,
): PopupBesideLine | null {
  if (line.length === 0) return null;
  let lowest = 0;
  let highest = 0;
  line.forEach(({ y }, index) => {
    if (y > line[lowest].y) lowest = index;
    if (y < line[highest].y) highest = index;
  });
  const belowTop = line[lowest].y + gapPx;
  if (belowTop >= visible.top && belowTop + heightPx <= visible.bottom) return { index: lowest, anchor: "top" };
  const aboveBottom = line[highest].y - gapPx;
  if (aboveBottom <= visible.bottom && aboveBottom - heightPx >= visible.top)
    return { index: highest, anchor: "bottom" };
  return null;
}

/**
 * 区間・道の小窓が見張る、規制のタブの番号の印。`seen`は入る所を決めた時点の印（タブを出していなければnull）、`awaitingOf`は規制のタブを
 * 開いたまま地図で押し、その区間の印がまだ届いていない区間。
 */
export interface MarksWatch<Segment> {
  readonly seen: readonly unknown[] | null;
  readonly awaitingOf: Segment | null;
}

/** 置き直し1回の、印の見張りの入力。 */
interface MarksWatchInput<Segment> {
  /** 中身を描いた後か（描く前の高さでは決めない）。 */
  readonly drawn: boolean;
  /** 開いた直後（区間は地図で押した直後）の最初の置き直しか。 */
  readonly justOpened: boolean;
  /** 区間の小窓ならその区間、道の小窓ならnull。 */
  readonly segment: Segment | null;
  /** いま地図に出ている印（タブを出していなければnull）。 */
  readonly shown: readonly unknown[] | null;
}

/** 置き直し1回の、印の見張りの結果。 */
interface MarksWatchStep<Segment> {
  readonly watch: MarksWatch<Segment>;
  /** タブを開いたまま押した直後で、出ている印がまだ前の区間のものでありうるか（タブは小窓の中で印を頼み直す）。 */
  readonly awaiting: boolean;
  /** 印が出たか: タブを開いた（nullから配列へ）か、押した区間の印が届いたかで、印が1つ以上ある。開いたままグラフでなぞって印が替わっても出ない。 */
  readonly arrived: boolean;
}

/** 置き直し1回ぶん、印の見張りを進める。同じ区間を押し直したときは、印が届き直さない（印は同じ配列のまま）。 */
export function watchMarks<Segment>(
  watch: MarksWatch<Segment>,
  { drawn, justOpened, segment, shown }: MarksWatchInput<Segment>,
): MarksWatchStep<Segment> {
  const tabOpened = drawn && shown !== null && watch.seen === null;
  const tappedArrived = drawn && segment !== null && watch.awaitingOf === segment && shown !== watch.seen;
  const awaiting = justOpened && segment !== null && shown !== null;
  return {
    watch: {
      seen: drawn ? shown : watch.seen,
      awaitingOf: awaiting ? segment : tappedArrived ? null : watch.awaitingOf,
    },
    awaiting,
    arrived: (tabOpened || tappedArrived) && (shown?.length ?? 0) > 0,
  };
}

/** 置き直し1回の、地図を寄せるかの入力。 */
interface PopupRevealInput {
  /** 開いた直後（区間は地図で押した直後）の最初の置き直しか。 */
  readonly justOpened: boolean;
  /** 出ている印がまだ前の区間のものでありうるか（`MarksWatchStep.awaiting`）。 */
  readonly awaiting: boolean;
  /** 印が出たか（`MarksWatchStep.arrived`）。 */
  readonly marksArrived: boolean;
  /** 出た印のどれかが見えている所の外にあるか。 */
  readonly markHidden: boolean;
  /** 線と印の下か上に入るか。 */
  readonly fitsLine: boolean;
  /** 線だけなら下か上に入るか。 */
  readonly fitsShape: boolean;
}

/**
 * 区間・道の小窓のために地図を寄せて見せるもの: 線と印（`line`）か、線だけ（`shape`）か、寄せない（null）。寄せるのは、開いた直後に入らない
 * ときと、印が出て入らないか印が見えないとき。押した直後に印がまだ前の区間のものでありうれば、線だけで決める（その区間の印が届いたら、
 * 印で決め直す）。ほかは、押したあとに利用者が動かした地図を戻さない。
 */
export function popupReveal({
  justOpened,
  awaiting,
  marksArrived,
  markHidden,
  fitsLine,
  fitsShape,
}: PopupRevealInput): "line" | "shape" | null {
  if (justOpened && awaiting) return fitsShape ? null : "shape";
  if (justOpened && !fitsLine) return "line";
  return marksArrived && (!fitsLine || markHidden) ? "line" : null;
}
