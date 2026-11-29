/**
 * The app's start-up screen: the same logo as the launch screen (index.html, and the Fire TV
 * splash), so opening the app reads as one screen until the first page is drawn.
 */
export function BootSplash({ status }: { status?: string }) {
  return (
    <div className="splash" role="status" aria-label={status ?? 'Starting ChillyPTV'}>
      <div className="splash-lock">
        <img className="splash-mark" src={`${import.meta.env.BASE_URL}logo-mark.svg`} alt="" />
        <div className="splash-word">
          Chilly<b>PTV</b>
        </div>
        <div className="splash-tag">Live TV · Movies · Series</div>
      </div>
      {status && <p className="splash-status">{status}</p>}
    </div>
  );
}
