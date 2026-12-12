import { useTranslation } from "react-i18next";
import { OFFICIAL_GUIDANCE_URLS } from "../utils/officialGuidance";
import SectionCard from "./SectionCard";

// Official, non-commercial UK services and the question each answers (#12133).
// Each entry has the id `official-<service>`, which page caveats link to.
const SERVICES = [
  "statePensionForecast",
  "niRecord",
  "pensionWise",
  "moneyHelper",
  "fcaRegister",
  "lifeExpectancy",
] as const;

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-blue-600 hover:underline"
    >
      {children}
    </a>
  );
}

export default function OfficialServicesCard() {
  const { t } = useTranslation();
  return (
    <SectionCard title={t("officialServices.title")} defaultOpen>
      <p className="text-sm text-[var(--surface-muted-color)]">
        {t("officialServices.intro")}
      </p>
      <dl className="mt-3 space-y-3">
        {SERVICES.map((service) => (
          <div key={service} id={`official-${service}`}>
            <dt className="font-medium">
              <ExternalLink href={OFFICIAL_GUIDANCE_URLS[service]}>
                {t(`officialServices.${service}.name`)}
              </ExternalLink>
            </dt>
            <dd className="text-sm text-[var(--surface-muted-color)]">
              {t(`officialServices.${service}.question`)}
              {service === "pensionWise" && (
                <>
                  {" "}
                  <ExternalLink href={OFFICIAL_GUIDANCE_URLS.pensionWiseEligibility}>
                    {t("officialServices.pensionWise.source")}
                  </ExternalLink>
                </>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </SectionCard>
  );
}
