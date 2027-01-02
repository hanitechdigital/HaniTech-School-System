// Pure payroll arithmetic. Monthly rates of Income Tax (Amendment) Proclamation 1395/2025;
// a school can change them from the Payroll page when the law changes.
export const DEFAULT_PAYROLL_SETTINGS = {
  brackets: [ // [upper limit of the band, rate %]; the last band has no limit
    [2000,0],[4000,15],[7000,20],[10000,25],[14000,30],[null,35]
  ],
  employeePension: 7,   // % of basic salary
  employerPension: 11,  // % of basic salary
  pensionBeforeTax: false,
  calendar: 'gregorian' // or 'ethiopian'
};
export const GREG_MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
export const ETH_MONTHS = ['Meskerem','Tikimt','Hidar','Tahsas','Tir','Yekatit','Megabit','Miazia','Ginbot','Sene','Hamle','Nehase'];

const money = v => Math.round((Number(v)||0)*100)/100;

export function incomeTax(taxable,brackets=DEFAULT_PAYROLL_SETTINGS.brackets){
  let tax = 0, lower = 0;
  for(const [limit,rate] of brackets){
    const upper = limit ?? Infinity;
    if(taxable <= lower) break;
    tax += (Math.min(taxable,upper)-lower)*rate/100;
    lower = upper;
  }
  return money(tax);
}

export function computePay(staff,settings=DEFAULT_PAYROLL_SETTINGS,otherDeductions=0){
  const basic = money(staff.basicSalary), allowance = money(staff.allowance), gross = money(basic+allowance);
  const pension = staff.pension === false ? 0 : money(basic*settings.employeePension/100);
  const employerPension = staff.pension === false ? 0 : money(basic*settings.employerPension/100);
  const tax = incomeTax(settings.pensionBeforeTax ? gross-pension : gross, settings.brackets);
  const other = money(otherDeductions);
  // "amount" is what the payroll costs the school, which is what the financial reports add up.
  return {basicSalary:basic, allowance, gross, tax, pension, employerPension, otherDeductions:other,
    netPay:money(gross-tax-pension-other), amount:money(gross+employerPension)};
}
