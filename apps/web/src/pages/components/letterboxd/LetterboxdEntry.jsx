import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { diaryDate, profileUrl, stars } from "../../../lib/letterboxd-view";
import { resolveLocale } from "../../../lib/format-date";
import "../../css/letterboxd.css";

// One diary entry: who, the film (linked to the library when it is there), stars, like, rewatch,
// date, and the review when there is one (clamped; the full text is on Letterboxd).
export default function LetterboxdEntry({ entry, showFilm = true, showWho = true }) {
  const { t } = useTranslation();
  const who = entry.name || entry.username;
  const film = `${entry.title}${entry.year ? ` (${entry.year})` : ""}`;
  return (
    <li className="lbx-entry">
      <div className="lbx-entry-head">
        {showWho ? (
          <a className="lbx-who" href={profileUrl(entry.username)} target="_blank" rel="noopener noreferrer">
            {who}
          </a>
        ) : null}
        {showFilm ? entry.itemId ? <Link to={`/libraries/item/${entry.itemId}`} className="lbx-film">{film}</Link> : <span className="lbx-film">{film}</span> : null}
        {entry.rating ? (
          <span className="lbx-stars" aria-label={`${entry.rating} / 5`}>
            {stars(entry.rating)}
          </span>
        ) : null}
        {entry.liked ? <span className="lbx-like" title={t("LETTERBOXD.LIKED")} aria-label={t("LETTERBOXD.LIKED")}>♥</span> : null}
        {entry.rewatch ? <span className="lbx-tag">{t("LETTERBOXD.REWATCH")}</span> : null}
        <time className="lbx-date" dateTime={entry.watchedDate || undefined}>{diaryDate(entry.watchedDate, resolveLocale())}</time>
      </div>
      {entry.review ? (
        <p className="lbx-review">
          {entry.review}
          {entry.link ? (
            <>
              {" "}
              <a href={entry.link} target="_blank" rel="noopener noreferrer">
                {t("LETTERBOXD.READ_MORE")}
              </a>
            </>
          ) : null}
        </p>
      ) : null}
    </li>
  );
}
