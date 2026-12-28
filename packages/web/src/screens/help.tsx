import { BestPrices } from '../components/market-header.tsx';
import { useText } from '../i18n/language.tsx';

export function HelpScreen({ onTour }: { readonly onTour: () => void }) {
  const text = useText();
  const { help } = text;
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
          {help.about.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <div className="about-actions">
          <button type="button" className="small-button" onClick={onTour}>
            {help.restartTour}
          </button>
          <a href="/licenses.txt" target="_blank" rel="noopener">
            {help.licenses}
          </a>
        </div>
      </section>
    </div>
  );
}
