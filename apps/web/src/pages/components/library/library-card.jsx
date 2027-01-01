import {useState} from "react";
import { Link } from "react-router-dom";
import "../../css/library/library-card.css";

import Card from 'react-bootstrap/Card';

import { Trans } from "react-i18next";
import i18next from "i18next";
import baseUrl from "../../../lib/baseurl";
import { libraryTypeMeta } from "../../../lib/library-types";
import { formatLastPlayedLabel, formatLastPlayedLine, libraryCardStatTiles, libraryListStatColumns, LIBRARY_LIST_STAT_COLUMNS } from "./library-card-format";

function LibraryCard(props) {
  // "loading" keeps the type tile visible under the artwork until it arrives, so a slow or
  // unreachable Jellyfin never leaves an empty black card.
  const [imageState, setImageState] = useState("loading");
  const libraryMeta = libraryTypeMeta(props.data.CollectionType);
  const TypeIcon = libraryMeta.icon;
  const libraryIcon = <TypeIcon size={"50%"} color="white" />;
  const typeChipIcon = <TypeIcon size={13} color="white" />;
  const default_image=<div className="default_library_image default_library_image_hover d-flex justify-content-center align-items-center">{libraryIcon} </div>;
  const typeLabel = libraryMeta.name;
  const scanLabel = props.scanning ? "Scanning..." : "Scan library";
  const statInput = {
    collectionType: props.data.CollectionType,
    plays: props.data.Plays,
    episodeCount: props.data.Episode_Count,
    librarySize: props.metadata && props.metadata.Size,
    files: props.metadata && props.metadata.files,
    seasonCount: props.data.Season_Count,
    totalTimeTicks: props.data && props.data.total_play_time,
    playbackSeconds: props.data.total_playback_duration,
  };
  const statTiles = libraryCardStatTiles(statInput);
  const listStats = libraryListStatColumns(statInput);
  const lastPlayedLine = formatLastPlayedLine(props.data.ItemName, props.data.LastActivity, i18next.t("ERROR_MESSAGES.N/A"));

  function handleScan(event) {
    event.preventDefault();
    event.stopPropagation();
    if (props.onScan && !props.scanDisabled && !props.scanning) {
      props.onScan();
    }
  }

  const scanButton = (
    <button
      className="library-scan-button"
      type="button"
      onClick={handleScan}
      disabled={props.scanDisabled || props.scanning}
      aria-label={scanLabel}
      title={scanLabel}
    >
      {props.scanIcon}
    </button>
  );

  const statGrid = (
    <div className="library-card-stat-grid">
      {statTiles.map((tile) => (
        <div key={tile.key}>
          <span><Trans i18nKey={tile.labelKey} /></span>
          <strong>{tile.value}</strong>
        </div>
      ))}
    </div>
  );

  const lastPlayed = (
    <>
      <span><Trans i18nKey="LIBRARY_CARD.LAST_PLAYED" /></span>
      <strong>{props.data.ItemName || `${i18next.t("ERROR_MESSAGES.N/A")}`}</strong>
      <small>{formatLastPlayedLabel(props.data.LastActivity)}</small>
    </>
  );

  if (props.viewMode === "list") {
    return (
      <article className="library-list-row library-list-grid">
        <Link to={`/libraries/${props.data.Id}`} className="library-list-main">
          <div className="library-list-thumb">
            {imageState !== "loaded" && default_image}
            {imageState !== "failed" && (
              <img
                className={`library-list-image${imageState === "loaded" ? "" : " is-loading"}`}
                src={baseUrl + "/proxy/Items/Images/Primary?id=" + props.data.Id + "&fillWidth=320&quality=55"}
                alt=""
                loading="lazy"
                decoding="async"
                onLoad={() => setImageState("loaded")}
                onError={() => setImageState("failed")}
              />
            )}
          </div>
          <span className="library-list-icon">{libraryIcon}</span>
          <div className="library-list-title">
            <strong>{props.data.Name}</strong>
            <span>{typeLabel}</span>
          </div>
        </Link>

        {listStats.map((tile) => (
          <div key={tile.key} className={`library-list-stat${tile.placeholder ? " is-placeholder" : ""}`}>
            <span><Trans i18nKey={tile.labelKey} /></span>
            <strong>{tile.value}</strong>
          </div>
        ))}

        <div className="library-list-last-played" title={lastPlayedLine.text}>
          <span><Trans i18nKey="LIBRARY_CARD.LAST_PLAYED" /></span>
          <strong>{lastPlayedLine.text}</strong>
        </div>

        <button
          className="library-scan-button library-list-scan-button"
          type="button"
          onClick={handleScan}
          disabled={props.scanDisabled || props.scanning}
          aria-label={scanLabel}
          title={scanLabel}
        >
          {props.scanIcon}
        </button>
      </article>
    );
  }

  return (
    <Card className="lib-card">
      <div className="library-card-image">
        <Link to={`/libraries/${props.data.Id}`} className="library-card-link">
          {imageState !== "loaded" && default_image}
          {imageState !== "failed" && (
            <Card.Img
              variant="top"
              className={`library-card-banner library-card-banner-hover${imageState === "loaded" ? "" : " is-loading"}`}
              src={baseUrl + "/proxy/Items/Images/Primary?id=" + props.data.Id + "&fillWidth=560&quality=55"}
              loading="lazy"
              decoding="async"
              onLoad={() => setImageState("loaded")}
              onError={() => setImageState("failed")}
            />
          )}
          <div className="library-card-image-overlay" />
        </Link>
        {scanButton}
        <Link to={`/libraries/${props.data.Id}`} className="library-card-hero-copy">
          <h2>{props.data.Name}</h2>
          <span className="library-type-chip">
            <span className="library-type-icon">{typeChipIcon}</span>
            <span className="library-type-label">{typeLabel}</span>
          </span>
        </Link>
      </div>

      <Card.Body className="library-card-details">
        {statGrid}
        <div className="library-card-footer">
          {lastPlayed}
        </div>
      </Card.Body>
    </Card>
  );
}

export function LibraryListHeader() {
  return (
    <div className="library-list-header library-list-grid" role="row">
      <span>Library</span>
      {LIBRARY_LIST_STAT_COLUMNS.map((column) => (
        <span key={column.key}><Trans i18nKey={column.labelKey} /></span>
      ))}
      <span><Trans i18nKey="LIBRARY_CARD.LAST_PLAYED" /></span>
      <span className="library-list-header-scan">Scan</span>
    </div>
  );
}

export default LibraryCard;
