import { Link } from "react-router";
import { GROUP_ORDER, PHONE, SCHEMA_BIZ, TOWNS } from "../content";
import { Seo } from "../components/Seo";
import { CallButton, Crumbs, Home, MaintLink } from "../components/ui";

export default function AreasPage() {
  return (
    <>
      <Seo
        title="Areas We Cover | Property Inspections UK"
        desc={`Property repairs, maintenance and landlord services across the UK. Find your town or city, or call ${PHONE} to check we cover you.`}
        path="/areas/"
        schema={[SCHEMA_BIZ]}
      />
      <section className="page-hero">
        <div className="wrap">
          <Crumbs><Home /> / Areas</Crumbs>
          <h1>Property inspections and maintenance: areas we cover</h1>
          <p className="lead">We work across the UK. These pages give local detail for the towns and cities we’re asked about most. If yours isn’t listed, ask. We may still be able to help.</p>
          <div className="cta-row" style={{ marginTop: "1.5rem" }}>
            <Link className="btn btn-primary" to="/#quote">Get a free quote</Link>
            <CallButton />
          </div>
        </div>
      </section>
      {GROUP_ORDER.map((g, i) => (
        <section key={g} className={i % 2 ? "section alt" : "section"}>
          <div className="wrap">
            <h2>{g}</h2>
            <div className="grid g3">
              {TOWNS.filter((t) => t.group === g).map((t) => (
                <MaintLink key={t.slug} slug={t.slug} className="card area-card">
                  <h3>{t.name}</h3>
                  <p>All of {t.name} and nearby</p>
                </MaintLink>
              ))}
            </div>
          </div>
        </section>
      ))}
    </>
  );
}
