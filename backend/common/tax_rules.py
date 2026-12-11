"""The UK tax and pension rules table: the one place each figure is typed (#12099).

``frontend/src/utils/taxRules.generated.ts`` is written from this module by
``scripts/generate_tax_rules_ts.py``. Run it after any change here; a pytest
check fails while the two differ.

Each value carries the tax year it was set for and the official page that
states it. State Pension age and minimum pension age are dated legislation
rather than yearly figures, so they stay with their date arithmetic in
``backend/common/pension.py``.

For a new tax year, add a new table with every value checked again and point
:data:`CURRENT_RULES` at it; the frontend warns once the table's year is over.

England, Wales and Northern Ireland only. Information only, not advice.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from functools import partial


@dataclass(frozen=True)
class Rule:
    value: float
    #: The official page that states the value.
    source: str
    #: The tax year the value was checked for, as "2026/27".
    tax_year: str


@dataclass(frozen=True)
class TaxRules:
    tax_year: str
    first_day: dt.date
    last_day: dt.date
    #: When the values were last compared with their sources.
    checked_on: dt.date

    # Income tax on pay and pension income.
    personal_allowance_gbp: Rule
    #: The allowance falls by £1 for every £2 of adjusted net income above this.
    allowance_taper_from_gbp: Rule
    #: Width of the basic-rate band, on top of the allowance.
    basic_rate_band_gbp: Rule
    additional_rate_from_gbp: Rule
    basic_rate: Rule
    higher_rate: Rule
    additional_rate: Rule

    # Employee (Class 1) National Insurance, annual thresholds.
    ni_primary_threshold_gbp: Rule
    ni_upper_limit_gbp: Rule
    ni_main_rate: Rule
    ni_upper_rate: Rule
    #: From April of this year only the capped amount of sacrificed salary avoids NI.
    sacrifice_ni_cap_from_year: Rule
    sacrifice_ni_cap_gbp: Rule

    # Pensions.
    pension_annual_allowance_gbp: Rule
    #: The limit once taxable money has been drawn flexibly from a pension.
    money_purchase_annual_allowance_gbp: Rule
    taper_threshold_income_gbp: Rule
    taper_adjusted_income_gbp: Rule
    taper_minimum_allowance_gbp: Rule
    #: The most tax-free cash a person can usually take in total.
    lump_sum_allowance_gbp: Rule
    #: Share of each draw from a person's own pot that is free of income tax.
    tax_free_share: Rule
    #: From this age at death, whoever inherits a pot pays income tax on it.
    inherited_taxed_from_age: Rule
    full_new_state_pension_weekly_gbp: Rule
    #: 52 weeks of the weekly rate, to the nearest pound.
    full_new_state_pension_annual_gbp: Rule

    # ISAs, and the limits for owners under 18.
    isa_annual_limit_gbp: Rule
    junior_isa_limit_gbp: Rule
    child_pension_limit_gbp: Rule

    # Inheritance tax (#12097).
    #: Each person's nil-rate band; what the first of a married couple or civil
    #: partners leaves unused passes to the other.
    iht_nil_rate_band_gbp: Rule
    #: Extra band for a home left to direct descendants, also transferable.
    iht_residence_nil_rate_band_gbp: Rule
    #: The residence band falls by £1 for every £2 of estate above this.
    iht_residence_taper_from_gbp: Rule
    iht_rate: Rule
    #: From April of this year unused pension funds count towards the estate.
    iht_pensions_in_estate_from_year: Rule


_INCOME_TAX = "https://www.gov.uk/income-tax-rates"
_PAYROLL = "https://www.gov.uk/guidance/rates-and-thresholds-for-employers-2026-to-2027"
_SALARY_SACRIFICE = (
    "https://www.gov.uk/government/publications/"
    "salary-sacrifice-reform-for-pension-contributions-effective-from-6-april-2029/"
    "salary-sacrifice-reform-for-pension-contributions"
)
_ANNUAL_ALLOWANCE = "https://www.gov.uk/tax-on-your-private-pension/annual-allowance"
_PENSION_RATES = "https://www.gov.uk/government/publications/rates-and-allowances-pension-schemes/pension-schemes-rates"
_TAPERED_ALLOWANCE = "https://www.gov.uk/guidance/pension-schemes-work-out-your-tapered-annual-allowance"
_LUMP_SUM = "https://www.gov.uk/tax-on-your-private-pension/lump-sum-allowance"
_DEATH_BENEFITS = "https://www.gov.uk/tax-on-pension-death-benefits"
_STATE_PENSION = "https://www.gov.uk/new-state-pension/what-youll-get"
_ISA = "https://www.gov.uk/individual-savings-accounts"
_JUNIOR_ISA = "https://www.gov.uk/junior-individual-savings-accounts/overview"
# Finance Act 2004 s.190: the "basic amount" relievable with no relevant UK earnings.
_CHILD_PENSION = "https://www.legislation.gov.uk/ukpga/2004/12/section/190"
_INHERITANCE_TAX = "https://www.gov.uk/inheritance-tax"
_RESIDENCE_BAND = "https://www.gov.uk/guidance/inheritance-tax-residence-nil-rate-band"
_PENSIONS_IN_ESTATE = (
    "https://www.gov.uk/government/publications/inheritance-tax-unused-pension-funds-and-death-benefits"
)

_in_2026_27 = partial(Rule, tax_year="2026/27")

RULES_2026_27 = TaxRules(
    tax_year="2026/27",
    first_day=dt.date(2026, 4, 6),
    last_day=dt.date(2027, 4, 5),
    checked_on=dt.date(2026, 12, 11),
    personal_allowance_gbp=_in_2026_27(12_570, _INCOME_TAX),
    allowance_taper_from_gbp=_in_2026_27(100_000, _INCOME_TAX),
    basic_rate_band_gbp=_in_2026_27(37_700, _PAYROLL),
    additional_rate_from_gbp=_in_2026_27(125_140, _INCOME_TAX),
    basic_rate=_in_2026_27(0.2, _INCOME_TAX),
    higher_rate=_in_2026_27(0.4, _INCOME_TAX),
    additional_rate=_in_2026_27(0.45, _INCOME_TAX),
    ni_primary_threshold_gbp=_in_2026_27(12_570, _PAYROLL),
    ni_upper_limit_gbp=_in_2026_27(50_270, _PAYROLL),
    ni_main_rate=_in_2026_27(0.08, _PAYROLL),
    ni_upper_rate=_in_2026_27(0.02, _PAYROLL),
    sacrifice_ni_cap_from_year=_in_2026_27(2029, _SALARY_SACRIFICE),
    sacrifice_ni_cap_gbp=_in_2026_27(2_000, _SALARY_SACRIFICE),
    pension_annual_allowance_gbp=_in_2026_27(60_000, _ANNUAL_ALLOWANCE),
    money_purchase_annual_allowance_gbp=_in_2026_27(10_000, _PENSION_RATES),
    taper_threshold_income_gbp=_in_2026_27(200_000, _TAPERED_ALLOWANCE),
    taper_adjusted_income_gbp=_in_2026_27(260_000, _TAPERED_ALLOWANCE),
    taper_minimum_allowance_gbp=_in_2026_27(10_000, _TAPERED_ALLOWANCE),
    lump_sum_allowance_gbp=_in_2026_27(268_275, _LUMP_SUM),
    tax_free_share=_in_2026_27(0.25, _LUMP_SUM),
    inherited_taxed_from_age=_in_2026_27(75, _DEATH_BENEFITS),
    full_new_state_pension_weekly_gbp=_in_2026_27(241.3, _STATE_PENSION),
    full_new_state_pension_annual_gbp=_in_2026_27(12_548, _STATE_PENSION),
    isa_annual_limit_gbp=_in_2026_27(20_000, _ISA),
    junior_isa_limit_gbp=_in_2026_27(9_000, _JUNIOR_ISA),
    child_pension_limit_gbp=_in_2026_27(3_600, _CHILD_PENSION),
    iht_nil_rate_band_gbp=_in_2026_27(325_000, _INHERITANCE_TAX),
    iht_residence_nil_rate_band_gbp=_in_2026_27(175_000, _RESIDENCE_BAND),
    iht_residence_taper_from_gbp=_in_2026_27(2_000_000, _RESIDENCE_BAND),
    iht_rate=_in_2026_27(0.4, _INHERITANCE_TAX),
    iht_pensions_in_estate_from_year=_in_2026_27(2027, _PENSIONS_IN_ESTATE),
)

#: The table every calculation reads.
CURRENT_RULES = RULES_2026_27
