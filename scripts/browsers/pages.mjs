// The pages whose pictures are kept: address, and what's pressed once it's open.
const COMPANY = "/crm/o/companies/6fd7dacd-653f-4837-a2d0-12dc0e710fbc";
export const pages = {
  front: ["/"], today: ["/today"], week: ["/today/week"], overview: ["/today/overview"], inbox: ["/inbox"], mail: ["/mail"], tasks: ["/tasks"], newtask: ["/tasks", "New task"], settings: ["/today", "Settings"], search: ["/search"],
  projects: ["/projects"], portfolios: ["/projects/portfolios"], goals: ["/projects/goals"], project: ["/p/p-launch"], projectboard: ["/p/p-launch/board"], timeline: ["/p/p-launch/timeline"], projectmonth: ["/p/p-launch/calendar"], docs: ["/p/p-launch/docs"], matrix: ["/p/p-launch/matrix"],
  team: ["/team"], people: ["/team/people"], workload: ["/team/workload"], insights: ["/team/insights"], trends: ["/team/insights/trends"],
  crm: ["/crm"], companies: ["/crm/o/companies"], company: [COMPANY], deals: ["/crm/o/deals"], emails: ["/crm/emails"], calls: ["/crm/calls"], reports: ["/crm/reports"], sequences: ["/crm/sequences"], workflows: ["/crm/workflows"], campaigns: ["/crm/campaigns"], crmsettings: ["/crm/settings"],
  terms: ["/terms"], privacy: ["/privacy"], support: ["/support"],
};
