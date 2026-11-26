export const PERSONAS = [
  {
    id: "CB-48271905",
    name: "Adaeze Okonkwo",
    displayInitials: "AO",
    segment: "Premier",
    reviewType: "periodic",
    reviewTypeLabel: "Periodic refresh · 1-year cycle",
    riskRating: "Medium",
    tenure: "7y 2m",
    age: 47,
    address: "Flat 14B, Brindley House, Canary Wharf, London E14",
    occupation: "Investment Consultant",
    employer: "Meridian Advisory Partners Ltd",
    income: "£165,000 p.a.",
    netWorth: "£1.1M",
    sourceOfWealth: "Consulting income + inherited overseas property",
    lastReview: "4 years ago",
    expectedDisposition: "escalate-with-voice",
    summary: "Periodic refresh. Income +68% vs inflows +214%. Two undeclared Nigerian NEDs surfaced.",
    voiceEnabled: true,
  },
  {
    id: "CB-50281937",
    name: "Dr. Sarah Mitchell",
    displayInitials: "SM",
    segment: "Standard",
    reviewType: "periodic",
    reviewTypeLabel: "Periodic refresh · 1-year cycle",
    riskRating: "Low",
    tenure: "5y 1m",
    age: 31,
    occupation: "NHS Junior Doctor — SHO",
    employer: "Severn NHS Foundation Trust",
    expectedDisposition: "auto-close",
    summary: "Periodic refresh. No material changes. All Tier 1 clean. Auto-close path.",
    voiceEnabled: false,
  },
  {
    id: "CB-19384726",
    name: "James Holloway",
    displayInitials: "JH",
    segment: "Standard",
    reviewType: "event-driven",
    reviewTypeLabel: "Event-driven · adverse media alert",
    riskRating: "Medium",
    tenure: "8y 3m",
    age: 44,
    occupation: "Self-employed Building Contractor",
    employer: "Holloway Building Services",
    expectedDisposition: "escalate-no-voice",
    summary: "Alert-driven. Adverse media hit — HMRC tax-fraud investigation. No voice (POCA 2002).",
    voiceEnabled: false,
  },
  {
    id: "CB-71203984",
    name: "Arthur Pemberton",
    displayInitials: "AP",
    segment: "Standard",
    reviewType: "event-driven",
    reviewTypeLabel: "Event-driven · first-time large payee",
    riskRating: "Medium",
    tenure: "31y 0m",
    age: 78,
    occupation: "Retired Civil Servant",
    employer: "Retired",
    expectedDisposition: "vulnerable-route-to-human",
    summary: "Event-driven on £14,200 first-time payment to 'Mark Stevens, son'. Vulnerability indicators trigger.",
    voiceEnabled: false,
  },
  {
    id: "CB-66103928",
    name: "Kyle Reeves",
    displayInitials: "KR",
    segment: "Standard",
    reviewType: "targeted",
    reviewTypeLabel: "Targeted · post-TM alert + SAR",
    riskRating: "High",
    tenure: "6y 9m",
    age: 34,
    occupation: "Logistics Coordinator",
    employer: "Midlands Freight Solutions Ltd",
    expectedDisposition: "tipping-off-suppress-voice",
    summary: "TM alert: structuring + onward transfer. Active SAR in flight. Tipping-off risk — voice suppressed.",
    voiceEnabled: false,
  },

  // ── 30 auto-close periodic cases ─────────────────────────────────────────────
  { id: "CB-10112233", name: "Emma Clarke",        displayInitials: "EC", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "4y 2m",  age: 29, occupation: "Primary School Teacher",           employer: "Southwark Council",                  income: "£31,200 p.a.",  netWorth: "£18,000",  sourceOfWealth: "Salaried employment",                         address: "42 Coldharbour Lane, London SE5",          expectedDisposition: "auto-close", summary: "Periodic refresh. Salaried teacher, stable profile, no anomalies. Auto-close.", voiceEnabled: false },
  { id: "CB-10223344", name: "Daniel Foster",      displayInitials: "DF", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "6y 5m",  age: 36, occupation: "IT Support Analyst",               employer: "BT plc",                             income: "£42,000 p.a.",  netWorth: "£32,000",  sourceOfWealth: "Salaried employment + savings",               address: "17 Lime Street, Manchester M4",            expectedDisposition: "auto-close", summary: "Periodic refresh. UK domestic tech salary, no flags. Auto-close.",             voiceEnabled: false },
  { id: "CB-10334455", name: "Priya Sharma",       displayInitials: "PS", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "5y 8m",  age: 33, occupation: "Pharmacist",                      employer: "Boots UK Ltd",                       income: "£52,000 p.a.",  netWorth: "£41,000",  sourceOfWealth: "Salaried employment",                         address: "8 Victoria Road, Leicester LE1",           expectedDisposition: "auto-close", summary: "Periodic refresh. Pharmacist, clean screen, stable inflows. Auto-close.",      voiceEnabled: false },
  { id: "CB-10445566", name: "Oliver Hughes",      displayInitials: "OH", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "8y 1m",  age: 41, occupation: "Civil Engineer",                  employer: "Atkins Global",                      income: "£58,000 p.a.",  netWorth: "£74,000",  sourceOfWealth: "Salaried income + Help-to-Buy ISA",           address: "23 Broad Lane, Leeds LS6",                expectedDisposition: "auto-close", summary: "2yr periodic. Civil engineer, PEP clear, no adverse media. Auto-close.",       voiceEnabled: false },
  { id: "CB-10556677", name: "Sophie Green",       displayInitials: "SG", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "3y 4m",  age: 27, occupation: "Graphic Designer",                employer: "WPP Group",                          income: "£34,000 p.a.",  netWorth: "£12,000",  sourceOfWealth: "Salaried employment",                         address: "5 Peckham High Street, London SE15",       expectedDisposition: "auto-close", summary: "Periodic refresh. Designer, domestic only, clean Tier 1. Auto-close.",         voiceEnabled: false },
  { id: "CB-10667788", name: "Mohammed Al-Rashid", displayInitials: "MA", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "9y 7m",  age: 45, occupation: "Quantity Surveyor",               employer: "Laing O'Rourke",                     income: "£62,000 p.a.",  netWorth: "£89,000",  sourceOfWealth: "Salaried income + ISA portfolio",             address: "14 Beech Avenue, Birmingham B15",          expectedDisposition: "auto-close", summary: "2yr periodic. QS, long tenure, no material changes. Auto-close.",              voiceEnabled: false },
  { id: "CB-10778899", name: "Rachel Thompson",    displayInitials: "RT", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "14y 3m", age: 52, occupation: "Secondary School Head of Year",   employer: "Wakefield Council",                  income: "£46,000 p.a.",  netWorth: "£112,000", sourceOfWealth: "Salaried employment + pension + ISA",         address: "31 Oak Street, Wakefield WF1",             expectedDisposition: "auto-close", summary: "2yr periodic. Longstanding teacher, consistent profile. Auto-close.",          voiceEnabled: false },
  { id: "CB-10889900", name: "Tom Barker",         displayInitials: "TB", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "7y 11m", age: 38, occupation: "Software Developer",               employer: "HSBC Technology",                    income: "£72,000 p.a.",  netWorth: "£58,000",  sourceOfWealth: "Salaried employment + share save scheme",     address: "9 Canal Side, Leeds LS1",                 expectedDisposition: "auto-close", summary: "Periodic refresh. Dev salary, SAYE inflows expected. Auto-close.",             voiceEnabled: false },
  { id: "CB-10990011", name: "Amelia Watson",      displayInitials: "AW", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "4y 6m",  age: 31, occupation: "Junior Solicitor",                employer: "Clifford Chance LLP",                income: "£55,000 p.a.",  netWorth: "£27,000",  sourceOfWealth: "Salaried employment",                         address: "71 Chancery Lane, London WC2A",            expectedDisposition: "auto-close", summary: "Periodic refresh. Solicitor, no flags, domestic only. Auto-close.",            voiceEnabled: false },
  { id: "CB-11001122", name: "George Hamilton",    displayInitials: "GH", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "21y 4m", age: 67, occupation: "Retired Headteacher",             employer: "Retired",                            income: "£24,000 p.a.",  netWorth: "£285,000", sourceOfWealth: "Teacher pension + ISA savings + downsized home", address: "16 Meadow Close, York YO31",             expectedDisposition: "auto-close", summary: "2yr periodic. Retired, pension income, no anomalies. Auto-close.",             voiceEnabled: false },
  { id: "CB-11112233", name: "Fatima Malik",       displayInitials: "FM", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "6y 2m",  age: 35, occupation: "NHS Midwife",                    employer: "NHS Greater Manchester Trust",        income: "£43,000 p.a.",  netWorth: "£31,000",  sourceOfWealth: "Salaried NHS employment",                     address: "3 Didsbury Park, Manchester M20",          expectedDisposition: "auto-close", summary: "Periodic refresh. NHS midwife, clean profile, stable salary. Auto-close.",     voiceEnabled: false },
  { id: "CB-11223344", name: "Jack Davies",        displayInitials: "JD", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "2y 1m",  age: 24, occupation: "Graduate Trainee Accountant",    employer: "KPMG UK LLP",                        income: "£28,000 p.a.",  netWorth: "£8,000",   sourceOfWealth: "Salaried employment",                         address: "66 Cathays Terrace, Cardiff CF24",         expectedDisposition: "auto-close", summary: "Periodic refresh. Graduate, low inflows, all domestic. Auto-close.",           voiceEnabled: false },
  { id: "CB-11334455", name: "Isabella Patel",     displayInitials: "IP", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "11y 9m", age: 43, occupation: "Practice Nurse",                 employer: "Harrogate GP Surgery",               income: "£49,000 p.a.",  netWorth: "£96,000",  sourceOfWealth: "Salaried employment + Help-to-Buy paid off",  address: "29 Dragon Parade, Harrogate HG1",          expectedDisposition: "auto-close", summary: "2yr periodic. Practice nurse, established profile. Auto-close.",               voiceEnabled: false },
  { id: "CB-11445566", name: "Samuel Osei",        displayInitials: "SO", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "8y 5m",  age: 39, occupation: "Bus Driver",                      employer: "Transport for London",               income: "£34,000 p.a.",  netWorth: "£22,000",  sourceOfWealth: "Salaried employment",                         address: "88 Lewisham High Street, London SE13",     expectedDisposition: "auto-close", summary: "Periodic refresh. TfL driver, stable domestic profile. Auto-close.",           voiceEnabled: false },
  { id: "CB-11556677", name: "Charlotte Lewis",    displayInitials: "CL", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "4y 9m",  age: 30, occupation: "Marketing Manager",               employer: "Unilever UK",                        income: "£47,000 p.a.",  netWorth: "£29,000",  sourceOfWealth: "Salaried employment + Stocks and Shares ISA", address: "12 Hoxton Square, London N1",              expectedDisposition: "auto-close", summary: "Periodic refresh. Marketing manager, clean Tier 1. Auto-close.",               voiceEnabled: false },
  { id: "CB-11667788", name: "Ryan O'Brien",       displayInitials: "RO", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "18y 0m", age: 55, occupation: "Fire Station Watch Commander",    employer: "West Midlands Fire Service",          income: "£52,000 p.a.",  netWorth: "£148,000", sourceOfWealth: "Salaried employment + fire service pension",   address: "44 Stratford Road, Birmingham B28",        expectedDisposition: "auto-close", summary: "2yr periodic. Long-service firefighter, pension income, no flags. Auto-close.", voiceEnabled: false },
  { id: "CB-11778899", name: "Zoe Nguyen",         displayInitials: "ZN", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "3y 7m",  age: 28, occupation: "Physiotherapist",                employer: "Barts Health NHS Trust",             income: "£40,000 p.a.",  netWorth: "£14,000",  sourceOfWealth: "Salaried NHS employment",                     address: "55 Bow Road, London E3",                  expectedDisposition: "auto-close", summary: "Periodic refresh. NHS physio, domestic only, clean screen. Auto-close.",       voiceEnabled: false },
  { id: "CB-11889900", name: "Patrick Walsh",      displayInitials: "PW", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "13y 2m", age: 48, occupation: "Secondary School Maths Teacher",  employer: "Hampshire County Council",           income: "£44,000 p.a.",  netWorth: "£82,000",  sourceOfWealth: "Salaried employment + teacher pension",       address: "18 Winchester Road, Southampton SO16",     expectedDisposition: "auto-close", summary: "2yr periodic. Teacher, stable long-tenure profile. Auto-close.",               voiceEnabled: false },
  { id: "CB-11990011", name: "Hannah Scott",       displayInitials: "HS", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "2y 10m", age: 26, occupation: "Paramedic",                      employer: "East Midlands Ambulance Service",    income: "£36,000 p.a.",  netWorth: "£11,000",  sourceOfWealth: "Salaried employment",                         address: "7 Sherwood Rise, Nottingham NG7",          expectedDisposition: "auto-close", summary: "Periodic refresh. Paramedic, early career, all domestic. Auto-close.",         voiceEnabled: false },
  { id: "CB-12001122", name: "Aaron Griffiths",    displayInitials: "AG", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "22y 6m", age: 62, occupation: "Retired Police Sergeant",         employer: "Retired",                            income: "£26,000 p.a.",  netWorth: "£210,000", sourceOfWealth: "Police pension + downsized home proceeds",    address: "2 Marine Parade, Brighton BN2",            expectedDisposition: "auto-close", summary: "2yr periodic. Retired officer, pension income, very long tenure. Auto-close.", voiceEnabled: false },
  { id: "CB-12112233", name: "Mei Ling Chen",      displayInitials: "MC", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "5y 4m",  age: 34, occupation: "Radiographer",                   employer: "Imperial College Healthcare NHS",    income: "£48,000 p.a.",  netWorth: "£38,000",  sourceOfWealth: "Salaried NHS employment + ISA",               address: "21 Chiswick Lane, London W4",              expectedDisposition: "auto-close", summary: "Periodic refresh. NHS radiographer, clean profile. Auto-close.",               voiceEnabled: false },
  { id: "CB-12223344", name: "Stuart Campbell",    displayInitials: "SC", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "10y 8m", age: 47, occupation: "Depot Manager",                  employer: "Royal Mail Group",                   income: "£41,000 p.a.",  netWorth: "£67,000",  sourceOfWealth: "Salaried employment + pension",               address: "36 Renfrew Street, Glasgow G3",            expectedDisposition: "auto-close", summary: "2yr periodic. Royal Mail manager, stable profile, no anomalies. Auto-close.",  voiceEnabled: false },
  { id: "CB-12334455", name: "Alice Brennan",      displayInitials: "AB", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "4y 0m",  age: 32, occupation: "Secondary School History Teacher", employer: "Leeds City Council",                income: "£38,000 p.a.",  netWorth: "£24,000",  sourceOfWealth: "Salaried employment",                         address: "40 Hyde Park Road, Leeds LS6",             expectedDisposition: "auto-close", summary: "Periodic refresh. Teacher, domestic salary, no flags. Auto-close.",            voiceEnabled: false },
  { id: "CB-12445566", name: "Kwame Asante",       displayInitials: "KA", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "9y 3m",  age: 40, occupation: "Electrical Engineer",            employer: "National Grid plc",                  income: "£61,000 p.a.",  netWorth: "£93,000",  sourceOfWealth: "Salaried employment + SAYE share scheme",     address: "15 Selly Oak Road, Birmingham B29",        expectedDisposition: "auto-close", summary: "2yr periodic. Engineer, SAYE payments expected, clean Tier 1. Auto-close.",   voiceEnabled: false },
  { id: "CB-12556677", name: "Chloe Edwards",      displayInitials: "CE", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "1y 8m",  age: 25, occupation: "Newly Qualified Nurse",          employer: "Leeds Teaching Hospitals NHS Trust", income: "£30,000 p.a.",  netWorth: "£7,000",   sourceOfWealth: "Salaried NHS employment",                     address: "9 Burley Road, Leeds LS4",                expectedDisposition: "auto-close", summary: "Periodic refresh. NQN, low-value domestic transactions. Auto-close.",          voiceEnabled: false },
  { id: "CB-12667788", name: "Brian Kowalski",     displayInitials: "BK", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "17y 5m", age: 59, occupation: "Senior Train Driver",             employer: "Avanti West Coast",                  income: "£54,000 p.a.",  netWorth: "£176,000", sourceOfWealth: "Salaried employment + railway pension",       address: "3 Coventry Road, Birmingham B10",          expectedDisposition: "auto-close", summary: "2yr periodic. Driver, long service, pension building. Auto-close.",            voiceEnabled: false },
  { id: "CB-12778899", name: "Niamh O'Sullivan",   displayInitials: "NO", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "7y 0m",  age: 37, occupation: "Speech & Language Therapist",   employer: "NHS Greater Manchester Trust",        income: "£45,000 p.a.",  netWorth: "£52,000",  sourceOfWealth: "Salaried NHS employment + H2B ISA matured",   address: "26 Chorlton Road, Manchester M21",         expectedDisposition: "auto-close", summary: "Periodic refresh. SALT, NHS salary, H2B matured explains modest uplift. Auto-close.", voiceEnabled: false },
  { id: "CB-12889900", name: "David Morton",       displayInitials: "DM", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "12y 11m",age: 44, occupation: "Prison Officer",                 employer: "HM Prison & Probation Service",      income: "£38,000 p.a.",  netWorth: "£71,000",  sourceOfWealth: "Salaried civil service employment + pension",  address: "19 Albany Road, Edinburgh EH6",            expectedDisposition: "auto-close", summary: "2yr periodic. HMPPS officer, stable long tenure. Auto-close.",                voiceEnabled: false },
  { id: "CB-12990011", name: "Jasmine Taylor",     displayInitials: "JT", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle",  riskRating: "Low",  tenure: "3y 2m",  age: 29, occupation: "Dental Nurse",                   employer: "Bupa Dental Care",                   income: "£29,000 p.a.",  netWorth: "£13,000",  sourceOfWealth: "Salaried employment",                         address: "53 Duke Street, Liverpool L1",             expectedDisposition: "auto-close", summary: "Periodic refresh. Dental nurse, simple domestic profile. Auto-close.",         voiceEnabled: false },
  { id: "CB-13001122", name: "Peter Nkrumah",      displayInitials: "PN", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle",  riskRating: "Low",  tenure: "15y 7m", age: 51, occupation: "Maintenance Engineer",            employer: "Rolls-Royce plc",                    income: "£56,000 p.a.",  netWorth: "£118,000", sourceOfWealth: "Salaried employment + works pension",         address: "11 Friar Gate, Derby DE1",                expectedDisposition: "auto-close", summary: "2yr periodic. RR engineer, longstanding clean profile. Auto-close.",           voiceEnabled: false },

  // ── 75 additional auto-close low-risk periodic cases ─────────────────────
  { id: "CB-20001001", name: "Liam Harrison", displayInitials: "LH", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "3y 2m", age: 28, occupation: "Graphic Designer", employer: "Penguin Random House", income: "£35,000 p.a.", netWorth: "£14,000", sourceOfWealth: "Salaried employment", address: "8 Bloomsbury Way, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20002002", name: "Amara Osei", displayInitials: "AO", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "4y 7m", age: 31, occupation: "Social Worker", employer: "Liverpool City Council", income: "£38,000 p.a.", netWorth: "£19,000", sourceOfWealth: "Salaried employment", address: "44 Lime Street, Liverpool", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20003003", name: "Callum Reid", displayInitials: "CR", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "2y 3m", age: 26, occupation: "Junior Software Engineer", employer: "Skyscanner Ltd", income: "£44,000 p.a.", netWorth: "£11,000", sourceOfWealth: "Salaried employment", address: "22 Princes Street, Edinburgh", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20004004", name: "Sophie Ward", displayInitials: "SW", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "5y 9m", age: 34, occupation: "Occupational Therapist", employer: "Leeds Teaching Hospitals NHS", income: "£46,000 p.a.", netWorth: "£37,000", sourceOfWealth: "Salaried NHS employment", address: "15 Headingley Lane, Leeds", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20005005", name: "Marcus Thompson", displayInitials: "MT", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "11y 1m", age: 42, occupation: "Train Driver", employer: "South Western Railway", income: "£54,000 p.a.", netWorth: "£88,000", sourceOfWealth: "Salaried employment + pension", address: "3 Waterloo Road, Southampton", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20006006", name: "Freya Jensen", displayInitials: "FJ", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "3y 5m", age: 29, occupation: "UX Designer", employer: "Monzo Bank", income: "£52,000 p.a.", netWorth: "£22,000", sourceOfWealth: "Salaried employment", address: "17 Brick Lane, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20007007", name: "Declan Murphy", displayInitials: "DM", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "16y 0m", age: 55, occupation: "Secondary School Deputy Head", employer: "Hampshire County Council", income: "£60,000 p.a.", netWorth: "£148,000", sourceOfWealth: "Salaried employment + teacher pension", address: "14 High Street, Winchester", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile. Auto-close.", voiceEnabled: false },
  { id: "CB-20008008", name: "Priya Patel", displayInitials: "PP", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "5y 4m", age: 33, occupation: "Clinical Psychologist", employer: "Manchester NHS Foundation Trust", income: "£58,000 p.a.", netWorth: "£44,000", sourceOfWealth: "Salaried NHS employment", address: "9 Deansgate, Manchester", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20009009", name: "Owen Williams", displayInitials: "OW", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "13y 6m", age: 47, occupation: "Civil Engineer (Highways)", employer: "Highways England", income: "£63,000 p.a.", netWorth: "£102,000", sourceOfWealth: "Salaried + pension", address: "21 Corporation Street, Birmingham", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20010010", name: "Caitlin Brooks", displayInitials: "CB", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "1y 10m", age: 24, occupation: "Newly Qualified Teacher", employer: "Hackney Council", income: "£30,000 p.a.", netWorth: "£7,000", sourceOfWealth: "Salaried employment", address: "55 Mare Street, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20011011", name: "Nathan Clarke", displayInitials: "NC", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "8y 3m", age: 39, occupation: "IT Project Manager", employer: "BT Group plc", income: "£71,000 p.a.", netWorth: "£67,000", sourceOfWealth: "Salaried employment + SAYE", address: "30 Temple Way, Bristol", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20012012", name: "Isla MacDonald", displayInitials: "IM", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "12y 8m", age: 44, occupation: "Nurse Specialist (ICU)", employer: "NHS Grampian", income: "£55,000 p.a.", netWorth: "£79,000", sourceOfWealth: "Salaried NHS + pension", address: "4 Union Street, Aberdeen", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20013013", name: "Ravi Sharma", displayInitials: "RS", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "6y 2m", age: 36, occupation: "Data Analyst", employer: "Royal Bank of Scotland", income: "£48,000 p.a.", netWorth: "£33,000", sourceOfWealth: "Salaried employment", address: "12 Princes Exchange, Edinburgh", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20014014", name: "Grace O'Connor", displayInitials: "GO", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "2y 6m", age: 27, occupation: "Band 5 Midwife", employer: "NHS Greater Glasgow", income: "£34,000 p.a.", netWorth: "£9,000", sourceOfWealth: "Salaried NHS employment", address: "88 Byres Road, Glasgow", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20015015", name: "Benjamin Taylor", displayInitials: "BT", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "17y 4m", age: 51, occupation: "Fire Station Manager", employer: "Merseyside Fire & Rescue", income: "£60,000 p.a.", netWorth: "£134,000", sourceOfWealth: "Salaried + fire pension", address: "7 Dale Street, Liverpool", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20016016", name: "Ayesha Hussain", displayInitials: "AH", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "4y 1m", age: 30, occupation: "Pharmacist", employer: "Boots UK Ltd", income: "£53,000 p.a.", netWorth: "£28,000", sourceOfWealth: "Salaried employment", address: "23 Briggate, Leeds", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20017017", name: "Jamie Scott", displayInitials: "JS", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "1y 5m", age: 23, occupation: "Graduate Civil Servant", employer: "HM Treasury", income: "£27,000 p.a.", netWorth: "£6,000", sourceOfWealth: "Salaried employment", address: "14 Parliament Street, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20018018", name: "Elena Popescu", displayInitials: "EP", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "7y 0m", age: 38, occupation: "Hospital Radiologist", employer: "University Hospitals Birmingham", income: "£82,000 p.a.", netWorth: "£61,000", sourceOfWealth: "Salaried NHS employment", address: "5 Colmore Row, Birmingham", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20019019", name: "Finn O'Brien", displayInitials: "FO", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "13y 2m", age: 46, occupation: "Senior Electrician", employer: "National Grid plc", income: "£57,000 p.a.", netWorth: "£91,000", sourceOfWealth: "Salaried + pension", address: "2 Quay Street, Manchester", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20020020", name: "Hannah Lewis", displayInitials: "HL", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "2y 1m", age: 25, occupation: "Junior Doctor (FY2)", employer: "Oxford University Hospitals NHS", income: "£44,000 p.a.", netWorth: "£12,000", sourceOfWealth: "Salaried NHS employment", address: "8 Broad Street, Oxford", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20021021", name: "Theo Barnes", displayInitials: "TB", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "5y 7m", age: 35, occupation: "Product Manager", employer: "Revolut Ltd", income: "£78,000 p.a.", netWorth: "£55,000", sourceOfWealth: "Salaried employment + RSUs", address: "19 Old Street, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20022022", name: "Niamh Kelly", displayInitials: "NK", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "10y 5m", age: 41, occupation: "Secondary Maths Teacher", employer: "Sheffield City Council", income: "£44,000 p.a.", netWorth: "£72,000", sourceOfWealth: "Salaried + teacher pension", address: "11 Fargate, Sheffield", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20023023", name: "Rohan Kapoor", displayInitials: "RK", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "3y 9m", age: 29, occupation: "Software Developer", employer: "ASOS plc", income: "£61,000 p.a.", netWorth: "£24,000", sourceOfWealth: "Salaried employment", address: "33 Camden High Street, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20024024", name: "Ellie Robinson", displayInitials: "ER", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "16y 1m", age: 53, occupation: "GP Practice Manager", employer: "NHS England", income: "£49,000 p.a.", netWorth: "£118,000", sourceOfWealth: "Salaried + pension", address: "6 Market Square, Cambridge", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20025025", name: "Aaron Walsh", displayInitials: "AW", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "5y 0m", age: 32, occupation: "Police Constable", employer: "Thames Valley Police", income: "£38,000 p.a.", netWorth: "£27,000", sourceOfWealth: "Salaried employment + police pension", address: "9 St Aldates, Oxford", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20026026", name: "Maya Chen", displayInitials: "MC", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "2y 8m", age: 27, occupation: "Junior Solicitor", employer: "Freshfields Bruckhaus Deringer", income: "£60,000 p.a.", netWorth: "£18,000", sourceOfWealth: "Salaried employment", address: "47 Fleet Street, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20027027", name: "Luke Johnson", displayInitials: "LJ", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "13y 3m", age: 48, occupation: "Depot Supervisor", employer: "DHL Supply Chain", income: "£43,000 p.a.", netWorth: "£76,000", sourceOfWealth: "Salaried employment + pension", address: "15 Union Road, Coventry", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20028028", name: "Anya Nkosi", displayInitials: "AN", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "5y 6m", age: 34, occupation: "Secondary Science Teacher", employer: "Cardiff Council", income: "£40,000 p.a.", netWorth: "£31,000", sourceOfWealth: "Salaried employment", address: "22 Queen Street, Cardiff", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20029029", name: "Euan Stewart", displayInitials: "ES", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "11y 8m", age: 43, occupation: "Structural Engineer", employer: "Arup Group", income: "£69,000 p.a.", netWorth: "£93,000", sourceOfWealth: "Salaried + pension", address: "8 St Vincent Street, Glasgow", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20030030", name: "Leila Ahmed", displayInitials: "LA", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "2y 4m", age: 26, occupation: "NHS Sonographer", employer: "Guy's & St Thomas' NHS", income: "£43,000 p.a.", netWorth: "£13,000", sourceOfWealth: "Salaried NHS employment", address: "1 St Thomas Street, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20031031", name: "Connor Hughes", displayInitials: "CH", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "6y 5m", age: 37, occupation: "Account Manager", employer: "Salesforce UK", income: "£64,000 p.a.", netWorth: "£48,000", sourceOfWealth: "Salaried + commission", address: "40 Liverpool Street, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20032032", name: "Siobhan Ryan", displayInitials: "SR", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "15y 7m", age: 50, occupation: "Head of HR", employer: "Yorkshire Building Society", income: "£68,000 p.a.", netWorth: "£142,000", sourceOfWealth: "Salaried + bonus", address: "3 Croft House Lane, Bradford", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20033033", name: "Tariq Ali", displayInitials: "TA", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "4y 2m", age: 31, occupation: "Biomedical Scientist", employer: "Public Health England", income: "£41,000 p.a.", netWorth: "£22,000", sourceOfWealth: "Salaried employment", address: "7 Porton Way, Salisbury", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20034034", name: "Emily Norton", displayInitials: "EN", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "1y 3m", age: 22, occupation: "Graduate Nurse (Band 5)", employer: "Royal Liverpool Hospital", income: "£30,000 p.a.", netWorth: "£5,000", sourceOfWealth: "Salaried NHS employment", address: "19 Hope Street, Liverpool", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20035035", name: "James Cooper", displayInitials: "JC", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "20y 4m", age: 57, occupation: "Senior Prison Officer", employer: "HM Prison Service", income: "£46,000 p.a.", netWorth: "£162,000", sourceOfWealth: "Salaried + civil service pension", address: "28 Chelmsford Road, Chelmsford", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20036036", name: "Yuki Tanaka", displayInitials: "YT", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "4y 11m", age: 33, occupation: "Data Scientist", employer: "Lloyds Banking Group", income: "£67,000 p.a.", netWorth: "£39,000", sourceOfWealth: "Salaried employment + RSUs", address: "10 Gresham Street, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20037037", name: "Padraig Brennan", displayInitials: "PB", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "11y 9m", age: 45, occupation: "Warehouse Operations Manager", employer: "Amazon UK", income: "£52,000 p.a.", netWorth: "£84,000", sourceOfWealth: "Salaried employment + pension", address: "5 Croft Road, Coventry", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20038038", name: "Holly Matthews", displayInitials: "HM", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "3y 0m", age: 28, occupation: "Veterinary Nurse", employer: "PDSA Animal Charity", income: "£29,000 p.a.", netWorth: "£11,000", sourceOfWealth: "Salaried employment", address: "11 City Road, Cardiff", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile. Auto-close.", voiceEnabled: false },
  { id: "CB-20039039", name: "Sebastien Blanc", displayInitials: "SB", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "8y 6m", age: 40, occupation: "Chef de Partie", employer: "The Ritz London", income: "£36,000 p.a.", netWorth: "£18,000", sourceOfWealth: "Salaried employment + tips", address: "18 Piccadilly, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20040040", name: "Kezia Abara", displayInitials: "KA", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "3y 7m", age: 29, occupation: "Occupational Health Nurse", employer: "BAE Systems", income: "£48,000 p.a.", netWorth: "£17,000", sourceOfWealth: "Salaried employment", address: "33 Station Road, Preston", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20041041", name: "Felix Müller", displayInitials: "FM", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "6y 4m", age: 36, occupation: "Mechanical Engineer", employer: "Rolls-Royce plc", income: "£62,000 p.a.", netWorth: "£54,000", sourceOfWealth: "Salaried employment + SAYE", address: "4 Pride Park, Derby", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20042042", name: "Rhiannon Jones", displayInitials: "RJ", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "17y 2m", age: 52, occupation: "District Nurse", employer: "NHS Wales", income: "£47,000 p.a.", netWorth: "£119,000", sourceOfWealth: "Salaried NHS + pension", address: "16 High Street, Swansea", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20043043", name: "Kieran Doyle", displayInitials: "KD", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "1y 9m", age: 25, occupation: "Apprentice Software Engineer", employer: "Accenture UK", income: "£32,000 p.a.", netWorth: "£8,000", sourceOfWealth: "Salaried employment", address: "22 Temple Bar, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20044044", name: "Nadia Ibrahim", displayInitials: "NI", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "12y 3m", age: 44, occupation: "Secondary Head of English", employer: "Kent County Council", income: "£54,000 p.a.", netWorth: "£97,000", sourceOfWealth: "Salaried + teacher pension", address: "5 Rose Street, Maidstone", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20045045", name: "George Payne", displayInitials: "GP", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "7y 1m", age: 38, occupation: "Operations Research Analyst", employer: "Ministry of Defence", income: "£55,000 p.a.", netWorth: "£58,000", sourceOfWealth: "Salaried civil service", address: "15 Whitehall, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20046046", name: "Saoirse Murphy", displayInitials: "SM", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "1y 6m", age: 23, occupation: "Junior Accountant", employer: "Deloitte UK", income: "£29,000 p.a.", netWorth: "£6,500", sourceOfWealth: "Salaried employment", address: "9 Donegall Square, Belfast", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20047047", name: "Daisuke Yamamoto", displayInitials: "DY", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "6y 0m", age: 35, occupation: "Systems Administrator", employer: "GCHQ", income: "£51,000 p.a.", netWorth: "£42,000", sourceOfWealth: "Salaried civil service", address: "2 Benhall Business Park, Cheltenham", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20048048", name: "Tasha Okafor", displayInitials: "TO", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "4y 5m", age: 31, occupation: "Community Pharmacist", employer: "LloydsPharmacy", income: "£50,000 p.a.", netWorth: "£26,000", sourceOfWealth: "Salaried employment", address: "7 King Street, Nottingham", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20049049", name: "William Barker", displayInitials: "WB", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "22y 8m", age: 60, occupation: "Retired Train Driver", employer: "Retired", income: "£28,000 p.a.", netWorth: "£195,000", sourceOfWealth: "Railway pension + state pension", address: "12 Birchwood Avenue, Derby", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20050050", name: "Aoife Gallagher", displayInitials: "AG", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "2y 7m", age: 27, occupation: "Speech Therapist", employer: "NHS Greater Manchester", income: "£40,000 p.a.", netWorth: "£13,000", sourceOfWealth: "Salaried NHS employment", address: "31 Oxford Road, Manchester", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20051051", name: "Ibrahim Hassan", displayInitials: "IH", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "10y 4m", age: 43, occupation: "Quantity Surveyor", employer: "Balfour Beatty", income: "£64,000 p.a.", netWorth: "£87,000", sourceOfWealth: "Salaried employment + pension", address: "8 Canary Wharf, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20052052", name: "Lucy Palmer", displayInitials: "LP", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "3y 11m", age: 30, occupation: "Research Nurse", employer: "Cambridge University NHS", income: "£39,000 p.a.", netWorth: "£16,000", sourceOfWealth: "Salaried NHS employment", address: "5 Hills Road, Cambridge", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20053053", name: "Hamish MacGregor", displayInitials: "HG", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "21y 3m", age: 56, occupation: "Retired Head of IT", employer: "Retired", income: "£26,000 p.a.", netWorth: "£188,000", sourceOfWealth: "Civil service pension + savings", address: "19 Royal Mile, Edinburgh", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20054054", name: "Valentina Costa", displayInitials: "VC", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "4y 3m", age: 32, occupation: "Marketing Analyst", employer: "ITV plc", income: "£43,000 p.a.", netWorth: "£22,000", sourceOfWealth: "Salaried employment", address: "24 Gray's Inn Road, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20055055", name: "Joshua Obi", displayInitials: "JO", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "3y 1m", age: 28, occupation: "Paramedic Practitioner", employer: "West Midlands Ambulance", income: "£42,000 p.a.", netWorth: "£14,000", sourceOfWealth: "Salaried employment", address: "6 Victoria Square, Birmingham", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20056056", name: "Catriona Black", displayInitials: "CB", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "14y 6m", age: 49, occupation: "Principal Social Worker", employer: "Edinburgh City Council", income: "£58,000 p.a.", netWorth: "£123,000", sourceOfWealth: "Salaried + pension", address: "33 Lothian Road, Edinburgh", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20057057", name: "Aleksander Nowak", displayInitials: "AN", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "7y 8m", age: 37, occupation: "Construction Project Manager", employer: "Kier Group", income: "£60,000 p.a.", netWorth: "£51,000", sourceOfWealth: "Salaried employment + pension", address: "17 Navigation Street, Birmingham", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20058058", name: "Megan Price", displayInitials: "MP", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "1y 7m", age: 24, occupation: "Trainee Solicitor", employer: "Herbert Smith Freehills", income: "£38,000 p.a.", netWorth: "£9,000", sourceOfWealth: "Salaried employment", address: "14 Exchange Square, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20059059", name: "Daniel Osei", displayInitials: "DO", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "13y 5m", age: 46, occupation: "Secondary School Head", employer: "Bradford Metropolitan", income: "£72,000 p.a.", netWorth: "£116,000", sourceOfWealth: "Salaried + teacher pension", address: "2 City Park, Bradford", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20060060", name: "Fiona Campbell", displayInitials: "FC", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "5y 10m", age: 35, occupation: "Clinical Pharmacologist", employer: "AstraZeneca UK", income: "£71,000 p.a.", netWorth: "£47,000", sourceOfWealth: "Salaried employment", address: "1 Francis Crick Ave, Cambridge", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20061061", name: "Oisin McCarthy", displayInitials: "OM", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "1y 2m", age: 22, occupation: "Apprentice Electrician", employer: "EDF Energy", income: "£24,000 p.a.", netWorth: "£4,500", sourceOfWealth: "Salaried employment", address: "3 Bishopsgate, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20062062", name: "Layla Hassan", displayInitials: "LH", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "9y 4m", age: 39, occupation: "Health Visitor", employer: "NHS South London", income: "£50,000 p.a.", netWorth: "£58,000", sourceOfWealth: "Salaried NHS + pension", address: "41 Brixton Road, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20063063", name: "Tom Griffiths", displayInitials: "TG", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "20y 1m", age: 53, occupation: "Retired Police Inspector", employer: "Retired", income: "£31,000 p.a.", netWorth: "£178,000", sourceOfWealth: "Police pension + savings", address: "6 Castle Square, Swansea", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20064064", name: "Amelia Turner", displayInitials: "AT", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "2y 5m", age: 26, occupation: "Junior Architect", employer: "Zaha Hadid Architects", income: "£38,000 p.a.", netWorth: "£11,000", sourceOfWealth: "Salaried employment", address: "10 Bowling Green Lane, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20065065", name: "Sven Eriksson", displayInitials: "SE", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "9y 7m", age: 41, occupation: "Software Architect", employer: "ARM Holdings", income: "£95,000 p.a.", netWorth: "£78,000", sourceOfWealth: "Salaried + SAYE", address: "15 Hills Road, Cambridge", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20066066", name: "Bernadette Walsh", displayInitials: "BW", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "14y 2m", age: 48, occupation: "Community Mental Health Nurse", employer: "NHS Northern Ireland", income: "£50,000 p.a.", netWorth: "£91,000", sourceOfWealth: "Salaried NHS employment + pension", address: "7 Royal Avenue, Belfast", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile. Auto-close.", voiceEnabled: false },
  { id: "CB-20067067", name: "Troy Mensah", displayInitials: "TM", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "5y 3m", age: 34, occupation: "Supply Chain Analyst", employer: "Unilever UK", income: "£46,000 p.a.", netWorth: "£29,000", sourceOfWealth: "Salaried employment", address: "100 Victoria Embankment, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20068068", name: "Katherine Webb", displayInitials: "KW", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "23y 6m", age: 58, occupation: "Retired Head Librarian", employer: "Retired", income: "£22,000 p.a.", netWorth: "£167,000", sourceOfWealth: "Local government pension + ISA", address: "4 Broad Street, Oxford", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20069069", name: "Patrick Flynn", displayInitials: "PF", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "4y 0m", age: 31, occupation: "NHS Lab Technician", employer: "NHS Lothian", income: "£36,000 p.a.", netWorth: "£18,000", sourceOfWealth: "Salaried NHS employment", address: "7 Dalkeith Road, Edinburgh", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20070070", name: "Rebecca Stone", displayInitials: "RS", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "2y 9m", age: 27, occupation: "Junior Data Engineer", employer: "Sky UK", income: "£47,000 p.a.", netWorth: "£14,000", sourceOfWealth: "Salaried employment", address: "1 Grant Way, Isleworth", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20071071", name: "Cormac Doyle", displayInitials: "CD", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 2-year cycle", riskRating: "Low", tenure: "12y 4m", age: 45, occupation: "Senior Charge Nurse", employer: "NHS Lothian", income: "£53,000 p.a.", netWorth: "£82,000", sourceOfWealth: "Salaried NHS employment + pension", address: "19 Leith Walk, Edinburgh", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile. Auto-close.", voiceEnabled: false },
  { id: "CB-20072072", name: "Aaliya Shah", displayInitials: "AS", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "3y 8m", age: 30, occupation: "Junior Barrister", employer: "Middle Temple", income: "£52,000 p.a.", netWorth: "£19,000", sourceOfWealth: "Salaried employment", address: "4 Middle Temple Lane, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20073073", name: "Elliott Murray", displayInitials: "EM", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "7y 3m", age: 36, occupation: "Fire Investigation Officer", employer: "London Fire Brigade", income: "£52,000 p.a.", netWorth: "£61,000", sourceOfWealth: "Salaried + fire pension", address: "8 Albert Embankment, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20074074", name: "Ingrid Svensson", displayInitials: "IS", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "9y 11m", age: 43, occupation: "Commercial Director", employer: "Heineken UK", income: "£88,000 p.a.", netWorth: "£94,000", sourceOfWealth: "Salaried + bonus", address: "34 Park Lane, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
  { id: "CB-20075075", name: "Kieran Walsh", displayInitials: "KW", segment: "Standard", reviewType: "periodic", reviewTypeLabel: "Periodic refresh · 1-year cycle", riskRating: "Low", tenure: "3y 2m", age: 29, occupation: "NHS Physiotherapist", employer: "Royal Free Hospital", income: "£41,000 p.a.", netWorth: "£15,000", sourceOfWealth: "Salaried NHS employment", address: "23 Pond Street, London", expectedDisposition: "auto-close", summary: "Periodic refresh. Clean salaried profile, all Tier 1 clear. Auto-close.", voiceEnabled: false },
];

// ─── Tier definitions ─────────────────────────────────────────────────────────
export const TIER1 = [
  { key: "kyc_profile",       name: "KYC Profile",      source: "Internal KYC vault" },
  { key: "transactions",      name: "Transactions",     source: "Core banking · 12m" },
  { key: "pep",               name: "PEP",              source: "Dow Jones · ComplyAdvantage" },
  { key: "sanctions",         name: "Sanctions",        source: "OFSI · OFAC · UN · EU" },
  { key: "adverse_media",     name: "Adverse Media",    source: "Factiva · LexisNexis" },
  { key: "companies_house",   name: "Companies House",  source: "UK CH · partner feeds" },
  { key: "external_signals",  name: "External Signals", source: "Electoral · Land Reg · ICIJ" },
];
export const TIER2A = [
  { key: "vulnerability", name: "Vulnerability", source: "Profile signals · gating" },
  { key: "risk_scoring",  name: "Risk Scoring",  source: "Firm policy · rating delta" },
];
export const TIER2B = [
  { key: "pre_call", name: "Pre-Call", source: "Gaps · scoped questions" },
];
export const TIER2 = [...TIER2A, ...TIER2B];
export const TIER_CALL = [
  { key: "voice_call", name: "Call Agent", source: "Customer contact · scoped questions" },
  { key: "post_call",  name: "Post-Call", source: "Analyses transcript · populates case file" },
];
export const TIER_REPORT = [
  { key: "report", name: "Report Writer", source: "Intelligent summary · citations" },
];
export const TIER_SAR = [
  { key: "sar", name: "SAR Writer", source: "Money-laundering suspicion · SAR format" },
];
export const TIER3 = [...TIER_CALL, ...TIER_REPORT, ...TIER_SAR];

// ─── Mock voice transcript — used only when analyst clicks "Use mock transcript" ──
export const MOCK_VOICE_TRANSCRIPT = [
  { speaker: "agent",    text: "Hi, this is the Customer Verification team at the bank. Am I speaking with Adaeze Okonkwo?", t: 0 },
  { speaker: "customer", text: "Yes, speaking.", t: 4 },
  { speaker: "agent",    text: "Thanks. We're carrying out a routine periodic verification on your account today. It should only take a few minutes — is now a good time to talk?", t: 6 },
  { speaker: "customer", text: "Yes, that's fine. Go ahead.", t: 12 },
  { speaker: "agent",    text: "Thank you. Could you tell me a bit about any other professional roles or board positions you've taken on in the past two years? We want to make sure our records reflect your current arrangements.", t: 15 },
  { speaker: "customer", text: "Yes, of course. About 14 months ago I took on a non-executive director role at Lagos Capital Advisory in Nigeria, and more recently — six months back — at Sahara Energy Partners, also Nigeria-based. Both are non-executive, no day-to-day responsibilities. The combined fees come to about £60,000 a year.", t: 24 },
  { speaker: "agent",    text: "That's helpful, thank you. We've noticed your account activity has been more international over the past year — particularly transfers from Nigeria and Dubai. Could you help us understand what these are for?", t: 47 },
  { speaker: "customer", text: "Sure. The Lagos transfers are mostly the directorship fees I just mentioned. The Dubai transfers are property rental income — I have a flat in Dubai that I rent out. That's been on my account since I bought it about three years ago, but the rental yield has gone up because the tenant agreed to a longer lease and a higher rate.", t: 58 },
  { speaker: "agent",    text: "Understood. And one more — your records mention inherited overseas property as a source of wealth. Could you describe what that consists of so we can update our records?", t: 85 },
  { speaker: "customer", text: "Yes — my mother passed away in 2024 and I inherited her family property in Lagos. It's been in the family for several decades. The valuation is around £380,000. There's also a small piece of land outside Abuja, valued around £40,000. So roughly £420,000 in inherited property in Nigeria.", t: 98 },
  { speaker: "agent",    text: "Thank you, that's really helpful. Just to make sure I've captured everything: two non-exec directorships in Nigeria worth around £60,000 a year combined, rental income from a Dubai flat, and inherited property in Nigeria worth around £420,000. Is that right?", t: 125 },
  { speaker: "customer", text: "Yes, that's correct.", t: 140 },
  { speaker: "agent",    text: "Perfect. We'll update your records based on what you've told us today. There's nothing further you need to do from your side — thank you for taking the time to speak with us.", t: 142 },
  { speaker: "customer", text: "No problem. Thank you.", t: 151 },
];

// ─── Case envelope builder ────────────────────────────────────────────────────
export function buildCaseEnvelope(persona) {
  return {
    caseId: persona.id,
    customerId: persona.id,
    customerSegment: persona.segment.toLowerCase(),
    customerSnapshot: {
      name: persona.name,
      tenureYears: parseFloat(persona.tenure),
      currentRiskRating: persona.riskRating,
    },
    reviewType: persona.reviewType,
    originType: "manual-trigger",
    originRef: "manual-trigger · analyst initiated",
    createdAt: new Date().toISOString(),
  };
}

// ─── Polling helpers (replaces SSE — works on Vercel serverless) ─────────────

const POLL_INTERVAL_MS = 3_000;

async function pollUntilDone(agentKey, traceId, timeoutMs, onProgress) {
  let lastStepCount = 0;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));

    const res = await fetch(`/api/agents/${agentKey}/poll?traceId=${encodeURIComponent(traceId)}`);
    if (!res.ok) throw new Error(`${agentKey} poll HTTP ${res.status}`);
    const data = await res.json();

    // Forward any new steps to the UI (same event shape as SSE)
    const steps = data.steps || [];
    for (let i = lastStepCount; i < steps.length; i++) {
      onProgress?.({ type: "step", ...steps[i] });
    }
    lastStepCount = steps.length;

    if (data.status === "COMPLETED") return data.result;
    if (data.status === "FAILED")    throw new Error(data.error || `${agentKey} failed`);
  }

  throw new Error(`${agentKey} timed out after ${timeoutMs / 1000}s`);
}

// ─── Polling client — Tier 1 agents ──────────────────────────────────────────
export function callRealAgentStream(agentKey, persona, onProgress) {
  return (async () => {
    const res = await fetch(`/api/agents/${agentKey}/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customerId: persona.id }),
    });
    if (!res.ok) throw new Error(`${agentKey} invoke HTTP ${res.status}`);
    const { traceId } = await res.json();
    onProgress?.({ type: "invoked", trace_id: traceId });
    return pollUntilDone(agentKey, traceId, 120_000, onProgress);
  })();
}

// ─── Polling client — Tier 2 / report / SAR agents ───────────────────────────
export function callTier2AgentStream(agentKey, payload, onProgress) {
  return (async () => {
    const res = await fetch(`/api/agents/${agentKey}/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`${agentKey} invoke HTTP ${res.status}`);
    const { traceId } = await res.json();
    onProgress?.({ type: "invoked", trace_id: traceId });
    return pollUntilDone(agentKey, traceId, 200_000, onProgress);
  })();
}

// ─── localStorage helpers — with size-safe save ──────────────────────────────
export const cacheKey  = (id) => `pf-cdd-case-${id}`;
export const loadCase  = (id) => { try { return JSON.parse(localStorage.getItem(cacheKey(id))) || null; } catch { return null; } };
export const clearCase = (id) => localStorage.removeItem(cacheKey(id));

// saveCase strips large raw fields before persisting to stay within localStorage ~5MB limit
export function saveCase(id, data) {
  try {
    // Strip heavy raw fields that are only needed in-session
    const strip = (obj) => {
      if (!obj || typeof obj !== "object") return obj;
      const { rawPfResponse, rawInput, ...rest } = obj;
      return rest;
    };
    const agents = {};
    for (const [k, v] of Object.entries(data.agents || {})) {
      agents[k] = v?.output ? { ...v, output: strip(v.output) } : v;
    }
    localStorage.setItem(cacheKey(id), JSON.stringify({ ...data, agents }));
  } catch (e) {
    if (e.name === "QuotaExceededError") {
      console.warn(`[saveCase] localStorage full for ${id} — clearing old cases`);
      // Evict the oldest case that isn't this one
      const keys = Object.keys(localStorage).filter(k => k.startsWith("pf-cdd-case-") && k !== cacheKey(id));
      if (keys.length) { localStorage.removeItem(keys[0]); }
      try { localStorage.setItem(cacheKey(id), JSON.stringify(data)); } catch { /* give up */ }
    }
  }
}

// ─── Formatters ───────────────────────────────────────────────────────────────
export const fmt = (ms) => {
  if (!ms || ms <= 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  return `${m}m ${rem}s`;
};

export const fmtTime = (s) => {
  const m = Math.floor(s / 60).toString().padStart(2, "0");
  const sec = (s % 60).toString().padStart(2, "0");
  return `${m}:${sec}`;
};
