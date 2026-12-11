import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import "@/i18n";
import OfficialServicesCard from "@/components/OfficialServicesCard";

describe("OfficialServicesCard (#12133)", () => {
  it("links exactly the official services, with nothing added to any URL", () => {
    render(<OfficialServicesCard />);

    expect(
      screen.getByRole("heading", { name: /Check this elsewhere/ }),
    ).toBeInTheDocument();
    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://www.gov.uk/check-state-pension",
      "https://www.gov.uk/check-national-insurance-record",
      "https://www.moneyhelper.org.uk/en/pensions-and-retirement/pension-wise",
      "https://www.gov.uk/plan-retirement-income/get-financial-advice",
      "https://www.moneyhelper.org.uk/en",
      "https://register.fca.org.uk/",
      "https://www.ons.gov.uk/peoplepopulationandcommunity/healthandsocialcare/healthandlifeexpectancies/articles/lifeexpectancycalculator/2019-06-07",
    ]);
    for (const link of links) {
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
    // The readiness caveat links to these two entries.
    for (const id of ["official-fcaRegister", "official-pensionWise"]) {
      expect(document.getElementById(id)).toBeInTheDocument();
    }
  });
});
