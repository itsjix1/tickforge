import { InstallButton } from '../components/install.tsx';
import { BestPrices } from '../components/market-header.tsx';
import { hasSeasons } from '../components/season.tsx';
import { useText } from '../i18n/language.tsx';
import { useSlice } from '../lib/slice.ts';
import { useSession } from '../market/context.ts';

export function HelpScreen({ onTour }: { readonly onTour: () => void }) {
  const text = useText();
  const { help } = text;
  const season = useSlice(useSession().season);
  const about = hasSeasons(season) ? [text.season.about, ...help.about] : help.about;
  return (
    <div className="page">
      <h1>{help.heading}</h1>
      <p className="lead">{help.intro}</p>
      <section className="card now-card" aria-labelledby="now-heading">
        <h2 id="now-heading">{help.now}</h2>
        <BestPrices />
      </section>
      <dl className="terms">
        {help.terms.map(({ id, name, text: explanation }) => (
          <div key={id} className="card">
            <dt>{name}</dt>
            <dd>{explanation}</dd>
          </div>
        ))}
      </dl>
      <section className="card about-card" aria-labelledby="about-heading">
        <h2 id="about-heading">{help.aboutHeading}</h2>
        <ul>
          {about.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <div className="about-actions">
          <button type="button" className="small-button" onClick={onTour}>
            {help.restartTour}
          </button>
          <InstallButton />
          <a href="/licenses.txt" target="_blank" rel="noopener">
            {help.licenses}
          </a>
        </div>
      </section>
    </div>
  );
}
