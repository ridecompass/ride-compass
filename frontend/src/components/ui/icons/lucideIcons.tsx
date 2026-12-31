// 意味の決まった汎用の形（lucide-react）を、自前の形と同じ呼び方と線の太さへ包んで書き出す。
import {
  Check,
  Mountain,
  NotebookText,
  Road,
  Sigma,
  ArrowUp,
  ArrowUpDown,
  Ban,
  Bike,
  BookOpen,
  ClipboardList,
  CircleQuestionMark,
  Clock,
  Cloud,
  CloudOff,
  Copy,
  CornerUpLeft,
  Download,
  Droplet,
  EllipsisVertical,
  Eye,
  EyeOff,
  Fence,
  FileText,
  Footprints,
  GripVertical,
  History,
  Info,
  Layers,
  Lock,
  LockOpen,
  Map as MapShape,
  MapPin,
  Minus,
  Moon,
  Navigation,
  Paintbrush,
  PersonStanding,
  Plus,
  SquareArrowOutUpRight,
  RotateCw,
  Search,
  Shield,
  SlidersHorizontal,
  ShieldCheck,
  Snowflake,
  Star,
  Sun,
  SunDim,
  Target,
  Thermometer,
  Trash,
  TriangleAlert,
  Volume2,
  VolumeOff,
  Wind,
  Zap,
  ZoomIn,
  Focus,
  type LucideIcon,
  Feather,
  Ruler,
} from "lucide-react";
import { LUCIDE_STROKE_WIDTH, type IconProps, type MapIconComponent } from "./icons";

/** lucideの形を、自前のアイコンと同じ呼び方（`size`だけを受け、既定16px）と
 * 同じ線の太さ（表示の大きさに対する比）にそろえる。 */
function fromLucide(Icon: LucideIcon, defaultSize = 16): MapIconComponent {
  return function LucideMapIcon({ size = defaultSize }: IconProps) {
    return <Icon size={size} strokeWidth={LUCIDE_STROKE_WIDTH} />;
  };
}

export const WarningTriangleIcon = fromLucide(TriangleAlert);
export const WindIcon = fromLucide(Wind);
export const BanIcon = fromLucide(Ban);
/** 地図の層「警察の規制情報（参考）」（台帳の写し）。 */
export const RegulationRegisterIcon = fromLucide(ClipboardList);
export const MountainIcon = fromLucide(Mountain);
export const RoadIcon = fromLucide(Road);
export const SigmaIcon = fromLucide(Sigma);
export const BicycleIcon = fromLucide(Bike);
/** 呼び出し側が風向のぶん回転させて使うため、上向きのまっすぐな矢印にしてある。 */
export const WindDirectionArrowIcon = fromLucide(ArrowUp);
export const ThermometerIcon = fromLucide(Thermometer);
/** 走行モード（現在地を追い続けて地図を動かす）。 */
export const RideModeIcon = fromLucide(Navigation);
export const RaindropIcon = fromLucide(Droplet);
export const SunIcon = fromLucide(Sun);
export const MoonIcon = fromLucide(Moon);
export const CloudIcon = fromLucide(Cloud);
export const SnowflakeIcon = fromLucide(Snowflake);
/** 作った候補と置いた地点を消して最初からやり直す。バツ印にしない——パネルを閉じる✕の隣に並び、同じ形だと見分けられない。 */
export const ClearRoutesIcon = fromLucide(Trash);
/** ルートを作る条件へ移る。 */
export const ChangeConditionsIcon = fromLucide(SlidersHorizontal);
/** 保存した地点・検索の履歴を消す。 */
export const DeleteSavedIcon = fromLucide(Trash);
/** 地点を保存する（まだ保存していない地点）。 */
export const SavePlaceIcon = fromLucide(Star);
/** 外の地図で開く。 */
export const ExternalLinkIcon = fromLucide(SquareArrowOutUpRight);
/** 保存した地点（塗った星。保存していない地点の`SavePlaceIcon`と対で、保存したかを形で見分ける）。 */
export function SavedPlaceIcon({ size = 16 }: IconProps) {
  return <Star size={size} strokeWidth={LUCIDE_STROKE_WIDTH} fill="currentColor" />;
}
/** 検索で選んだ地点の履歴（保存した地点の塗った星と見分ける）。 */
export const PlaceHistoryIcon = fromLucide(History);
export const InfoIcon = fromLucide(Info, 14);
export const ZoomInIcon = fromLucide(Plus);
export const ZoomOutIcon = fromLucide(Minus);
export const CopyIcon = fromLucide(Copy);
export const RedrawMapIcon = fromLucide(RotateCw);
/** 項目を選ぶ間の、一覧に並べる項目（`UnlistedIcon`と対で、並べるかを形で見分ける）。 */
export const ListedIcon = fromLucide(Eye);
export const UnlistedIcon = fromLucide(EyeOff);
/** 負荷で道を塗る（「負荷の色分け」の入口）。 */
export const BurdenPaintIcon = fromLucide(Paintbrush);
export const ShieldIcon = fromLucide(Shield);
export const TargetIcon = fromLucide(Target);
export const ClockIcon = fromLucide(Clock);
/** 最も早く着くルート。 */
export const FastestRouteIcon = fromLucide(Zap);
/** 負荷が最も少ないルート。 */
export const LeastBurdenRouteIcon = fromLucide(Feather);
/** 距離で選んだルート（頼んだ距離に最も近い・最短）。 */
export const DistanceRouteIcon = fromLucide(Ruler);
/** 見つけた中で一番軽いルート（塗った星）。 */
export function LightestRouteIcon({ size = 16 }: IconProps) {
  return <Star size={size} strokeWidth={LUCIDE_STROKE_WIDTH} fill="currentColor" />;
}
export const LayersStackIcon = fromLucide(Layers);
export const MenuIcon = fromLucide(EllipsisVertical);
export const DownloadIcon = fromLucide(Download);
export const HelpIcon = fromLucide(CircleQuestionMark);
/** 初めて開いたときに出す案内を、もう一度出す。 */
export const IntroIcon = fromLucide(BookOpen);
/** 自分の走りを見返す走行ログ。 */
export const RideLogIcon = fromLucide(NotebookText);
/** 利用規約。 */
export const TermsIcon = fromLucide(FileText);
/** 並びの中で今選んでいるもの。 */
export const ChosenIcon = fromLucide(Check);
/** プライバシーポリシー。 */
export const PrivacyIcon = fromLucide(ShieldCheck);
/** 地図の上の1地点。 */
export const SelectedSpotIcon = fromLucide(MapPin);
/** 押さえたまま上下へ動かして、行の順を入れ替える所。 */
export const ReorderHandleIcon = fromLucide(GripVertical);
/** 走行中の地図への触れを受け付けないロックの間。 */
export const MapLockedIcon = fromLucide(Lock);
/** 走行中の地図のロックを外している間（押すとロックする）。 */
export const MapUnlockedIcon = fromLucide(LockOpen);
/** 走行中の音声案内を入れている間。 */
export const VoiceOnIcon = fromLucide(Volume2);
/** 走行中の音声案内を切っている間（押すと入れる）。 */
export const VoiceOffIcon = fromLucide(VolumeOff);
/** 走行中に、画面を点けたままほぼ黒の画面にする。 */
export const DarkScreenIcon = fromLucide(SunDim);
/** 取れなかったものを取り直す。 */
export const RetryIcon = fromLucide(RotateCw);
/** 取れていない情報がある印。警報の色と取り違えないよう、三角の形を使わない。 */
export const NotFetchedIcon = fromLucide(CloudOff);
/** 時刻を送った重ねを、いまの時刻に戻す。 */
export const BackToNowIcon = fromLucide(History);
/** 地点を住所・施設で探す。 */
export const SearchPlaceIcon = fromLucide(Search);
/** 選んだ区間へ地図を寄せる。 */
export const ShowSectionOnMapIcon = fromLucide(Focus);
/** 今の拡大率では地図に描かない（拡大すると描く）。 */
export const ZoomRequiredIcon = fromLucide(ZoomIn);
/** Street View を開く地点と向きの矢印を出す（Google マップの Street View の人の形）。 */
export const StreetViewIcon = fromLucide(PersonStanding);
/** 編集で作ったルートの元にしたルートを見る。 */
export const ShowOriginIcon = fromLucide(CornerUpLeft);
/** 畳んだ全体図を開く。 */
export const OverviewMapIcon = fromLucide(MapShape);
/** 地図の層「歩行者用の道」（自転車を降りて歩く道）。 */
export const FootpathIcon = fromLucide(Footprints);
/** 難所のエレベーター（階を上り下りする）。 */
export const ElevatorIcon = fromLucide(ArrowUpDown);
/** 難所の自転車止めの柵と踏み越し段。 */
export const BarrierIcon = fromLucide(Fence);
