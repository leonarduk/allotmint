import { TopMoversPage } from "../components/TopMoversPage";
import { useTranslation } from "react-i18next";

export default function TopMovers() {
  const { t } = useTranslation();

  return (
    <div className="container mx-auto p-4">
      <h2 className="mb-4 text-xl md:text-2xl">
        {t("app.modes.movers", { defaultValue: "Top Movers" })}
      </h2>
      <TopMoversPage />
    </div>
  );
}
