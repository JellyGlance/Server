import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import axios from "../../../lib/axios_instance";
import { stars } from "../../../lib/letterboxd-view";
import LetterboxdEntry from "./LetterboxdEntry";
import "../../css/letterboxd.css";

// A film's page: what you, the household and your Letterboxd friends logged and wrote about it.
export default function FilmLetterboxd({ title, year, tmdbId }) {
  const { t } = useTranslation();
  const [data, setData] = useState(null);

  useEffect(() => {
    let active = true;
    if (!title) return undefined;
    axios
      .get("/api/letterboxd/film", { headers: { Authorization: `Bearer ${localStorage.getItem("token")}` }, params: { title, year: year || undefined, tmdbId: tmdbId || undefined } })
      .then((response) => active && setData(response.data))
      .catch(() => active && setData(null));
    return () => {
      active = false;
    };
  }, [title, year, tmdbId]);

  if (!data) return null;
  const anything = data.mine.length || data.household.length || data.friends.length;
  if (!anything && !data.linked) return null;

  return (
    <section className="lbx-card lbx-film-card">
      <header className="lbx-card-head">
        <h2>
          <span className="lbx-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          {t("LETTERBOXD.FILM_TITLE")}
        </h2>
        {data.householdAverage != null ? <span className="lbx-average">{t("LETTERBOXD.FILM_HOUSEHOLD_AVERAGE", { rating: stars(data.householdAverage) })}</span> : null}
      </header>
      {!anything ? <p className="lbx-muted">{t("LETTERBOXD.FILM_NONE")}</p> : null}
      {[
        ["FILM_YOU", data.mine, false],
        ["FILM_HOUSEHOLD", data.household, true],
        ["FILM_FRIENDS", data.friends, true],
      ].map(([label, entries, showWho]) =>
        entries.length ? (
          <div key={label} className="lbx-film-group">
            <h3>{t(`LETTERBOXD.${label}`)}</h3>
            <ul className="lbx-list">
              {entries.slice(0, 12).map((entry, index) => (
                <LetterboxdEntry key={`${entry.username}-${entry.watchedDate}-${index}`} entry={entry} showFilm={false} showWho={showWho} />
              ))}
            </ul>
          </div>
        ) : null
      )}
      {!data.linked ? <p className="lbx-muted">{t("LETTERBOXD.FILM_LINK_PROMPT")}</p> : null}
    </section>
  );
}
