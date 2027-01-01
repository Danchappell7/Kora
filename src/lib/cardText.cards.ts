/* Made-up business cards for cardText.test.ts: nobody's names, numbers kept free for films and examples, addresses that don't exist.
   One line of print to a line: its height, then its words. "||" starts the other column; an empty line is a gap. */
import type { CardLine } from "./cardText";

export interface Expected { name?: string; job?: string; company?: string; email?: string; phones?: string[]; website?: string; address?: string }
export interface Made { what: string; print: string; is: Expected }

/** As a phone would hand it over. */
export function printed(print: string): CardLine[] {
  const out: CardLine[] = [];
  let y = 40;
  for (const row of print.replace(/^\n|\n\s*$/g, "").split("\n")) {
    if (!row.trim()) { y += 60; continue; }
    let tall = 0;
    row.split("||").forEach((part, col) => {
      const m = /^\s*(\d+)\s+(.*?)\s*$/.exec(part);
      if (!m) return;
      const h = +m[1]; tall = Math.max(tall, h);
      out.push({ text: m[2], x: 60 + col * 620, y, w: Math.round(m[2].length * h * 0.5), h });
    });
    y += Math.round(tall * 1.45);
  }
  return out;
}

const c = (what: string, print: string, is: Expected): Made => ({ what, print, is });

/** The ones the rules were made with. */
export const CARDS: Made[] = [
  c("UK, plain", `
40 Ada Park
22 Head of Buying

28 Gantry Works Ltd
18 12 Mill Lane, Falmouth TR11 3XA
18 T 01326 496 012
18 M 07700 900 123
18 ada.park@gantryworks.example
18 www.gantryworks.example`, { name: "Ada Park", job: "Head of Buying", company: "Gantry Works Ltd", email: "ada.park@gantryworks.example", phones: ["+447700900123", "+441326496012"], website: "gantryworks.example", address: "12 Mill Lane, Falmouth TR11 3XA" }),
  c("UK, two columns", `
52 NORTHWIND STUDIO

34 Leo Grant || 18 +44 (0)20 7946 0018
20 Creative Director || 18 leo@northwindstudio.example
18 || 18 northwindstudio.example
18 || 18 4 Carver Street
18 || 18 London SE1 9XX`, { name: "Leo Grant", job: "Creative Director", company: "NORTHWIND STUDIO", email: "leo@northwindstudio.example", phones: ["+442079460018"], website: "northwindstudio.example", address: "4 Carver Street, London SE1 9XX" }),
  c("UK, the other way up: the numbers first, the name last", `
18 07700 900456
18 m.okafor@harbourlane.example
18 Unit 4, The Old Mill
18 Bristol BS1 4QQ

26 Operations Manager
40 Maya Okafor
30 Harbour Lane`, { name: "Maya Okafor", job: "Operations Manager", company: "Harbour Lane", email: "m.okafor@harbourlane.example", phones: ["+447700900456"], address: "Unit 4, The Old Mill, Bristol BS1 4QQ" }),
  c("UK, everything in capitals", `
36 TOM O'NEILL
20 MANAGING DIRECTOR
28 BLUE HARBOUR CONSULTING
18 TEL: 0161 496 0333
18 FAX: 0161 496 0334
18 TOM.ONEILL@BLUEHARBOUR.EXAMPLE
18 WWW.BLUEHARBOUR.EXAMPLE`, { name: "Tom O'Neill", job: "Managing Director", company: "BLUE HARBOUR CONSULTING", email: "tom.oneill@blueharbour.example", phones: ["+441614960333"], website: "blueharbour.example" }),
  c("UK, several numbers and a fax", `
34 Priya Shah
20 Senior Account Manager
26 Fernside Print Ltd
18 Direct 020 7946 0201
18 Switchboard 020 7946 0200
18 Mobile 07700 900321
18 Fax 020 7946 0299
18 priya.shah@fernsideprint.example`, { name: "Priya Shah", job: "Senior Account Manager", company: "Fernside Print Ltd", email: "priya.shah@fernsideprint.example", phones: ["+447700900321", "+442079460201", "+442079460200"] }),
  c("UK, all on a few lines", `
30 Jon Abara | Partner
24 Abara & Finch LLP
16 t: 020 7946 0456 | m: 07700 900789 | e: jon@abarafinch.example
16 7 Quill Court, London EC2A 4XX`, { name: "Jon Abara", job: "Partner", company: "Abara & Finch LLP", email: "jon@abarafinch.example", phones: ["+447700900789", "+442079460456"], address: "7 Quill Court, London EC2A 4XX" }),
  c("UK, letters after the name", `
34 Dr Helen Marsh MBA PhD
20 Medical Director
26 Willow Road Clinic
18 helen.marsh@willowroad.example
18 0117 496 0100`, { name: "Dr Helen Marsh", job: "Medical Director", company: "Willow Road Clinic", email: "helen.marsh@willowroad.example", phones: ["+441174960100"] }),
  c("UK, a name with a hyphen, a name with two parts", `
32 Anna-Lena Smith-Jones
18 Project Lead, Cooper & Vale
18 anna-lena.smith-jones@coopervale.example
18 07700 900222`, { name: "Anna-Lena Smith-Jones", job: "Project Lead", company: "Cooper & Vale", email: "anna-lena.smith-jones@coopervale.example", phones: ["+447700900222"] }),
  c("UK, no email at all", `
30 Sam Whitlock
18 Joiner and cabinet maker
18 07700 900111
18 Penryn`, { name: "Sam Whitlock", job: "Joiner and cabinet maker", phones: ["+447700900111"] }),
  c("UK, a shared address", `
36 The Copper Kettle
20 Nadia Rahman, Owner
16 hello@copperkettle.example
16 01273 496 555`, { name: "Nadia Rahman", job: "Owner", company: "The Copper Kettle", email: "hello@copperkettle.example", phones: ["+441273496555"] }),
  c("UK, a mail provider's address", `
34 Ruth Ellery
18 Illustrator
18 ruthellery@gmail.com
18 www.ruthellery.example`, { name: "Ruth Ellery", job: "Illustrator", email: "ruthellery@gmail.com", website: "ruthellery.example" }),
  c("UK, signs read as letters", `
32 Callum Reid
18 Sales Executive
24 Stonebridge Motors
16 & 0131 496 0777
16 D +44 7700 900654
16 M callum@stonebridgemotors.example
16 Q 88 Dock Street, Leith EH6 6XX`, { name: "Callum Reid", job: "Sales Executive", company: "Stonebridge Motors", email: "callum@stonebridgemotors.example", phones: ["+447700900654", "+441314960777"], address: "88 Dock Street, Leith EH6 6XX" }),
  c("UK, the firm's papers in small print", `
32 Grace Oduya
20 Finance Director
26 Tallow & Wick Limited
16 g.oduya@tallowandwick.example
16 020 7946 0666
12 Registered in England No. 01234567
12 VAT No. GB 123 4567 89`, { name: "Grace Oduya", job: "Finance Director", company: "Tallow & Wick Limited", email: "g.oduya@tallowandwick.example", phones: ["+442079460666"] }),
  c("UK, a slogan larger than it should be", `
44 Lantern
20 We light the way home

30 Owen Pryce
18 Designer
16 owen@lantern.example`, { name: "Owen Pryce", job: "Designer", company: "Lantern", email: "owen@lantern.example" }),
  c("UK, spaces slipped into the addresses", `
32 Isla Duncan
18 Editor
24 Papermill Press
16 isla @ papermillpress. example
16 www. papermillpress.example
16 O7700 9OO 818`, { name: "Isla Duncan", job: "Editor", company: "Papermill Press", email: "isla@papermillpress.example", website: "papermillpress.example", phones: ["+447700900818"] }),
  c("US, plain", `
38 Jordan Blake
20 Vice President, Sales
28 Ridgeline Partners LLC
16 400 Harbor Street, Suite 210
16 Portland, OR 97201
16 O: (503) 555-0142
16 C: (503) 555-0187
16 jblake@ridgelinepartners.example`, { name: "Jordan Blake", job: "Vice President, Sales", company: "Ridgeline Partners LLC", email: "jblake@ridgelinepartners.example", phones: ["+15035550187", "+15035550142"], address: "400 Harbor Street, Suite 210, Portland, OR 97201" }),
  c("US, dots and a one", `
34 Casey Lin, CPA
18 Accountant
18 1.415.555.0110
18 casey.lin@bayledger.example
26 Bay Ledger Inc.`, { name: "Casey Lin", job: "Accountant", company: "Bay Ledger Inc.", email: "casey.lin@bayledger.example", phones: ["+14155550110"] }),
  c("US, a middle letter and a line for each", `
30 Morgan T. Ellis
18 Attorney at Law
24 Ellis & Howe
16 mellis@ellishowe.example
16 Tel 212-555-0166
16 Fax 212-555-0167
16 90 Spruce Avenue
16 New York, NY 10007`, { name: "Morgan T. Ellis", job: "Attorney at Law", company: "Ellis & Howe", email: "mellis@ellishowe.example", phones: ["+12125550166"], address: "90 Spruce Avenue, New York, NY 10007" }),
  c("US, a name in capitals with Mc", `
34 DANA MCALLISTER
18 REAL ESTATE BROKER
16 DANA@PINECRESTHOMES.EXAMPLE
16 303.555.0121
26 PINE CREST HOMES`, { name: "Dana McAllister", job: "Real Estate Broker", company: "PINE CREST HOMES", email: "dana@pinecresthomes.example", phones: ["+13035550121"] }),
  c("German, plain", `
36 Max Brandt
20 Vertriebsleiter
28 Lindenhof Werkzeuge GmbH
16 Lindwurmstraße 12
16 80337 München
16 Tel. 089 99998-120
16 Fax 089 99998-199
16 Mobil 0171 3920012
16 max.brandt@lindenhof-werkzeuge.example
16 www.lindenhof-werkzeuge.example`, { name: "Max Brandt", job: "Vertriebsleiter", company: "Lindenhof Werkzeuge GmbH", email: "max.brandt@lindenhof-werkzeuge.example", phones: ["+491713920012", "+498999998120"], website: "lindenhof-werkzeuge.example", address: "Lindwurmstraße 12, 80337 München" }),
  c("German, an engineer's titles and an umlaut", `
32 Dipl.-Ing. Jürgen Müller
18 Geschäftsführer
26 Müller Anlagenbau GmbH
16 Industriestr. 5 · 70565 Stuttgart
16 +49 711 9999-10
16 juergen.mueller@mueller-anlagenbau.example`, { name: "Jürgen Müller", job: "Geschäftsführer", company: "Müller Anlagenbau GmbH", email: "juergen.mueller@mueller-anlagenbau.example", phones: ["+49711999910"], address: "Industriestr. 5, 70565 Stuttgart" }),
  c("German, a doctor and a tax number", `
30 Dr. Katharina Vogel
18 Rechtsanwältin
24 Kanzlei Vogel
16 Telefon: 030 23125 010
16 Telefax: 030 23125 011
16 kanzlei@vogel-recht.example
12 USt-IdNr. DE123456789
16 Torstraße 44, 10119 Berlin`, { name: "Dr Katharina Vogel", job: "Rechtsanwältin", company: "Kanzlei Vogel", email: "kanzlei@vogel-recht.example", phones: ["+493023125010"], address: "Torstraße 44, 10119 Berlin" }),
  c("German and English, a job in each", `
32 Lena Hoffmann
18 Leiterin Einkauf
18 Head of Procurement
24 Nordlicht AG
16 lena.hoffmann@nordlicht.example
16 +49 40 66969 123`, { name: "Lena Hoffmann", job: "Leiterin Einkauf", company: "Nordlicht AG", email: "lena.hoffmann@nordlicht.example", phones: ["+494066969123"] }),
  c("French, the family's name in capitals", `
34 Marie DUPONT
18 Directrice commerciale
26 Atelier Lumière SARL
16 14 rue des Lilas
16 75020 Paris
16 Tél. : 01 99 00 12 34
16 Port. : 06 39 98 12 34
16 marie.dupont@atelierlumiere.example`, { name: "Marie Dupont", job: "Directrice commerciale", company: "Atelier Lumière SARL", email: "marie.dupont@atelierlumiere.example", phones: ["+33639981234", "+33199001234"], address: "14 rue des Lilas, 75020 Paris" }),
  c("French, capitals first", `
32 LEROY Antoine
18 Ingénieur
24 Voltéa
16 antoine.leroy@voltea.example
16 +33 6 39 98 55 10`, { name: "Antoine Leroy", job: "Ingénieur", company: "Voltéa", email: "antoine.leroy@voltea.example", phones: ["+33639985510"] }),
  c("French, a double first name", `
32 Jean-Pierre Lemoine
18 Gérant
24 Boulangerie Lemoine
16 T. +33 (0)1 99 00 45 67
16 jp.lemoine@boulangerielemoine.example
16 3 place du Marché, 69002 Lyon, France`, { name: "Jean-Pierre Lemoine", job: "Gérant", company: "Boulangerie Lemoine", email: "jp.lemoine@boulangerielemoine.example", phones: ["+33199004567"], address: "3 place du Marché, 69002 Lyon, France" }),
  c("Spanish, two family names", `
32 María García López
18 Directora de Marketing
26 Olivares del Sur S.L.
16 Calle Mayor 15, 2º
16 41001 Sevilla
16 Móvil: 600 000 012
16 Tel.: 954 000 012
16 maria.garcia@olivaresdelsur.example`, { name: "María García López", job: "Directora de Marketing", company: "Olivares del Sur S.L.", email: "maria.garcia@olivaresdelsur.example", phones: ["+34600000012", "+34954000012"], address: "Calle Mayor 15, 2º, 41001 Sevilla" }),
  c("Spanish, with the country's code", `
30 Javier Ruiz de la Torre
18 Gerente
24 Talleres Ruiz
16 +34 911 000 034
16 jruiz@talleresruiz.example`, { name: "Javier Ruiz de la Torre", job: "Gerente", company: "Talleres Ruiz", email: "jruiz@talleresruiz.example", phones: ["+34911000034"] }),
  c("Polish letters", `
34 Łukasz Wiśniewski
18 Kierownik projektu
26 Bursztyn Sp. z o.o.
16 ul. Długa 8
16 80-827 Gdańsk
16 tel. 58 000 00 12
16 kom. 600 000 034
16 lukasz.wisniewski@bursztyn.example`, { name: "Łukasz Wiśniewski", job: "Kierownik projektu", company: "Bursztyn Sp. z o.o.", email: "lukasz.wisniewski@bursztyn.example", phones: ["+48600000034", "+48580000012"], address: "ul. Długa 8, 80-827 Gdańsk" }),
  c("Polish, in capitals", `
32 AGNIESZKA ŻÓŁTOWSKA
18 SPECJALISTKA DS. SPRZEDAŻY
24 DREWNO I DOM
16 +48 600 000 056
16 a.zoltowska@drewnoidom.example`, { name: "Agnieszka Żółtowska", job: "Specjalistka Ds. Sprzedaży", company: "DREWNO I DOM", email: "a.zoltowska@drewnoidom.example", phones: ["+48600000056"] }),
  c("Turkish letters, in capitals", `
32 IŞIL YILDIRIM
18 SATIŞ MÜDÜRÜ
26 BOĞAZ TEKSTİL A.Ş.
16 Atatürk Cad. No: 12
16 34710 Kadıköy / İstanbul
16 Tel: 0216 000 00 12
16 GSM: 0500 000 00 34
16 isil.yildirim@bogaztekstil.example`, { name: "Işıl Yıldırım", job: "Satış Müdürü", company: "BOĞAZ TEKSTİL A.Ş.", email: "isil.yildirim@bogaztekstil.example", phones: ["+905000000034", "+902160000012"], address: "Atatürk Cad. No: 12, 34710 Kadıköy / İstanbul" }),
  c("Turkish, as written", `
32 Çağla Öztürk
18 Mimar
24 Öztürk Mimarlık
16 cagla@ozturkmimarlik.example
16 +90 500 000 00 78`, { name: "Çağla Öztürk", job: "Mimar", company: "Öztürk Mimarlık", email: "cagla@ozturkmimarlik.example", phones: ["+905000000078"] }),
  c("a logo in two words, one over the other", `
60 GANTRY
60 WORKS

28 Ivy Chen
18 Workshop Manager
16 ivy@gantryworks.example
16 07700 900333`, { name: "Ivy Chen", job: "Workshop Manager", company: "GANTRY WORKS", email: "ivy@gantryworks.example", phones: ["+447700900333"] }),
  c("first name and family name on two lines", `
44 Theo
44 Marchetti
18 Photographer
16 theo.marchetti@marchettistudio.example
24 Marchetti Studio`, { name: "Theo Marchetti", job: "Photographer", company: "Marchetti Studio", email: "theo.marchetti@marchettistudio.example" }),
  c("headings in a column of their own", `
32 Nora Lindqvist
18 Consultant
26 Birch & Bay

16 Mobile || 16 +44 7700 900555
16 Office || 16 +44 20 7946 0555
16 Fax || 16 +44 20 7946 0556
16 Email || 16 nora@birchandbay.example`, { name: "Nora Lindqvist", job: "Consultant", company: "Birch & Bay", email: "nora@birchandbay.example", phones: ["+447700900555", "+442079460555"] }),
  c("a Dutch name with small words", `
32 Pieter van der Berg
18 Sales Manager
24 Tulpenveld B.V.
16 Keizersgracht 100
16 1015 AA Amsterdam
16 pvanderberg@tulpenveld.example
16 +31 20 000 0012`, { name: "Pieter van der Berg", job: "Sales Manager", company: "Tulpenveld B.V.", email: "pvanderberg@tulpenveld.example", phones: ["+31200000012"], address: "Keizersgracht 100, 1015 AA Amsterdam" }),
  c("Italian", `
32 Chiara Bianchi
18 Responsabile vendite
24 Ceramiche Bianchi S.r.l.
16 Via Garibaldi 22, 40124 Bologna
16 Cell. +39 333 000 0012
16 chiara@ceramichebianchi.example`, { name: "Chiara Bianchi", job: "Responsabile vendite", company: "Ceramiche Bianchi S.r.l.", email: "chiara@ceramichebianchi.example", phones: ["+393330000012"], address: "Via Garibaldi 22, 40124 Bologna" }),
  c("only a name and an email", `
30 Felix Adeyemi
16 felix@adeyemi.example`, { name: "Felix Adeyemi", email: "felix@adeyemi.example" }),
  c("two people: nobody is sure, so nobody", `
28 Rosa Whitfield
28 Karl Whitfield
24 Whitfield Flowers
16 flowers@whitfield.example
16 01904 496 010`, { company: "Whitfield Flowers", email: "flowers@whitfield.example", phones: ["+441904496010"] }),
  c("only a shop: a firm is nobody's name", `
50 Blue Harbour
18 Fish and Chips
16 01326 496 020`, { phones: ["+441326496020"] }),
  c("two offices: neither address", `
32 Amir Haddad
18 Associate
24 Haddad Legal
14 2 Fleet Yard, London EC4Y 1XX || 14 9 Cross Street, Leeds LS1 2XX
16 amir.haddad@haddadlegal.example`, { name: "Amir Haddad", job: "Associate", company: "Haddad Legal", email: "amir.haddad@haddadlegal.example" }),
  c("LinkedIn and Instagram aren't the firm's site", `
32 Zoe Harper
18 Stylist
16 zoe@zoeharper.example
14 linkedin.com/in/zoe-harper
14 @zoeharperstyle
16 zoeharper.example`, { name: "Zoe Harper", job: "Stylist", email: "zoe@zoeharper.example", website: "zoeharper.example" }),
  c("an address in short: the first letter and the family's name", `
32 Winston Achebe
18 Chief Technology Officer
24 Signalfire Systems
16 wachebe@signalfiresystems.example`, { name: "Winston Achebe", job: "Chief Technology Officer", company: "Signalfire Systems", email: "wachebe@signalfiresystems.example" }),
  c("small letters all over", `
30 mina sato
16 art director
24 paper crane
14 mina@papercrane.example
14 07700 900777`, { name: "Mina Sato", job: "art director", company: "paper crane", email: "mina@papercrane.example", phones: ["+447700900777"] }),
  c("a number with no country to it, and nothing else that says", `
32 Oskar Lund
18 Analyst
16 oskar@lund.example
16 22 00 00 12`, { name: "Oskar Lund", job: "Analyst", email: "oskar@lund.example" }),
  c("Irish, its own code", `
32 Aoife Ní Bhriain
18 Solicitor
24 Liffey Law
16 +353 20 910 0012
16 aoife@liffeylaw.example
16 12 Dame Street, Dublin 2, Ireland`, { name: "Aoife Ní Bhriain", job: "Solicitor", company: "Liffey Law", email: "aoife@liffeylaw.example", phones: ["+353209100012"], address: "12 Dame Street, Dublin 2, Ireland" }),
  c("Swiss", `
32 Reto Baumann
18 Projektleiter
24 Alpstein AG
16 Bahnhofstrasse 21
16 9000 St. Gallen
16 Schweiz
16 reto.baumann@alpstein.example
16 T +41 71 000 00 12`, { name: "Reto Baumann", job: "Projektleiter", company: "Alpstein AG", email: "reto.baumann@alpstein.example", phones: ["+41710000012"], address: "Bahnhofstrasse 21, 9000 St. Gallen, Schweiz" }),
  c("a job over two lines", `
32 Beth Carver
18 Head of Communications
18 and Public Affairs
24 Mosaic Trust
16 beth.carver@mosaictrust.example`, { name: "Beth Carver", job: "Head of Communications and Public Affairs", company: "Mosaic Trust", email: "beth.carver@mosaictrust.example" }),
  c("the firm's initials in its address: its name is the big one", `
48 Harbour & Vale
28 Tess Morley
18 Buyer
16 tess@hv.example`, { name: "Tess Morley", job: "Buyer", company: "Harbour & Vale", email: "tess@hv.example" }),
];

/** Written afterwards, in five lots, each before the rules had seen it: on that first go 13 of their 441 fields were wrong (2.9 %) and 24 left empty.
 *  Whoever changes the rules writes some new ones first, and looks at what comes of those. */
export const OTHERS: Made[] = [
  c("a solicitor with the firm above and a strapline below", `
30 CARVER, HOLT & MAY
14 Solicitors since 1921
26 Imogen Holt
16 Senior Associate
14 DDI: +44 (0)113 496 0155
14 imogen.holt@carverholtmay.example
14 Park House, 11 Canal Street, Leeds LS1 4XX`, { name: "Imogen Holt", job: "Senior Associate", company: "CARVER, HOLT & MAY", email: "imogen.holt@carverholtmay.example", phones: ["+441134960155"], address: "Park House, 11 Canal Street, Leeds LS1 4XX" }),
  c("the name between the number and the address", `
16 +44 7700 900861
34 Deborah Quist
16 dq@quistandco.example
18 Interior design
16 22 Bell Yard, Bath BA1 1XX`, { name: "Deborah Quist", email: "dq@quistandco.example", phones: ["+447700900861"], address: "22 Bell Yard, Bath BA1 1XX" }),
  c("a tech firm's card with nothing but lower-case shapes", `
40 pebble
22 Rui Tavares
16 Product Designer
14 rui@pebble.example
14 pebble.example`, { name: "Rui Tavares", job: "Product Designer", company: "pebble", email: "rui@pebble.example", website: "pebble.example" }),
  c("a hotel with a toll-free number", `
34 Seaview Hotel
24 Gloria Mendes
16 Guest Relations Manager
14 Toll free 1-800-555-0199
14 Cell 305-555-0133
14 gmendes@seaviewhotel.example
14 77 Ocean Drive, Miami, FL 33139`, { name: "Gloria Mendes", job: "Guest Relations Manager", company: "Seaview Hotel", email: "gmendes@seaviewhotel.example", phones: ["+13055550133", "+18005550199"], address: "77 Ocean Drive, Miami, FL 33139" }),
  c("German, a dash for the direct line", `
28 Sabine Keller
16 Assistentin der Geschäftsführung
24 Keller & Sohn KG
14 Am Markt 3, 28195 Bremen
14 Fon 0421 000-12 · Fax 0421 000-99
14 s.keller@keller-sohn.example`, { name: "Sabine Keller", job: "Assistentin der Geschäftsführung", company: "Keller & Sohn KG", email: "s.keller@keller-sohn.example", address: "Am Markt 3, 28195 Bremen" }),
  c("French, a firm without letters after it", `
24 Cabinet Morel
30 Émilie Rousseau
16 Avocate associée
14 8 avenue Foch, 31000 Toulouse
14 Tél 05 99 00 11 22
14 Fax 05 99 00 11 23
14 e.rousseau@cabinetmorel.example`, { name: "Émilie Rousseau", job: "Avocate associée", company: "Cabinet Morel", email: "e.rousseau@cabinetmorel.example", phones: ["+33599001122"], address: "8 avenue Foch, 31000 Toulouse" }),
  c("Spanish, in capitals", `
30 CARMEN ORTEGA VIDAL
16 JEFA DE COMPRAS
22 CONSERVAS DEL NORTE S.A.
14 Avda. de la Paz 40, 48001 Bilbao, España
14 carmen.ortega@conservasdelnorte.example
14 M 600 000 078`, { name: "Carmen Ortega Vidal", job: "Jefa de Compras", company: "CONSERVAS DEL NORTE S.A.", email: "carmen.ortega@conservasdelnorte.example", phones: ["+34600000078"], address: "Avda. de la Paz 40, 48001 Bilbao, España" }),
  c("Polish, a professor", `
28 prof. Zofia Krawczyk
16 Radca prawny
20 Kancelaria Krawczyk
14 al. Jerozolimskie 100, 00-807 Warszawa
14 zofia@krawczyk.example
14 +48 22 000 00 90`, { name: "Prof Zofia Krawczyk", job: "Radca prawny", company: "Kancelaria Krawczyk", email: "zofia@krawczyk.example", phones: ["+48220000090"], address: "al. Jerozolimskie 100, 00-807 Warszawa" }),
  c("Turkish, a doctor", `
28 Dr. Ömer Şahin
16 Genel Müdür
22 Şahin Lojistik Ltd. Şti.
14 omer.sahin@sahinlojistik.example
14 T: +90 312 000 00 45 F: +90 312 000 00 46`, { name: "Dr Ömer Şahin", job: "Genel Müdür", company: "Şahin Lojistik Ltd. Şti.", email: "omer.sahin@sahinlojistik.example", phones: ["+903120000045"] }),
  c("two columns, the logo at the right", `
30 Hannah Frost || 44 FROSTWORK
16 Studio Manager || 14 Ceramics & glass
14 hannah@frostwork.example
14 07700 900404`, { name: "Hannah Frost", job: "Studio Manager", company: "FROSTWORK", email: "hannah@frostwork.example", phones: ["+447700900404"] }),
  c("a name, a place and a date of nothing", `
26 Yusuf Demir
16 Barista
20 Third Wave Coffee
14 Open daily 8-18
14 yusufdemir@outlook.com`, { name: "Yusuf Demir", job: "Barista", company: "Third Wave Coffee", email: "yusufdemir@outlook.com" }),
  c("a council, its own sort of address", `
24 Millbrook Town Council
28 Cllr Peter Nash
14 Ward member, Canal Side
14 peter.nash@millbrook.example
14 01632 960 120`, { name: "Peter Nash", company: "Millbrook Town Council", email: "peter.nash@millbrook.example", phones: ["+441632960120"] }),
  c("an estate agent with a partner's line under the name", `
30 Fraser & Bligh
24 Kirsty Bligh MRICS
14 Partner
14 Commercial property
14 kirsty.bligh@fraserbligh.example
14 0141 496 0188 / 07700 900188`, { name: "Kirsty Bligh", job: "Partner", company: "Fraser & Bligh", email: "kirsty.bligh@fraserbligh.example", phones: ["+447700900188", "+441414960188"] }),
  c("a card with its back's words on it", `
26 Ben Achterberg
14 Founder
30 Loop & Ladder
14 ben@loopandladder.example
18 Kitchens made to last
14 Registered office: 3 Long Row, Derby DE1 1XX. Company No 09876543`, { name: "Ben Achterberg", job: "Founder", company: "Loop & Ladder", email: "ben@loopandladder.example" }),
  c("a freelancer: her name is the firm", `
34 Lucia Ferrante
16 Translator, Italian and English
14 hello@luciaferrante.example
14 luciaferrante.example`, { name: "Lucia Ferrante", job: "Translator, Italian and English", email: "hello@luciaferrante.example", website: "luciaferrante.example" }),
  c("a school", `
24 Ashgrove Primary School
28 Mrs J. Whitaker
16 Head Teacher
14 office@ashgrove.example
14 0115 496 0111`, { job: "Head Teacher", company: "Ashgrove Primary School", email: "office@ashgrove.example", phones: ["+441154960111"] }),
  c("a bakery in Wales, the owner in small letters under it", `
48 Bara & Co
18 sourdough, pastries, coffee
24 Megan Rhys
14 Head Baker
14 megan@baraandco.example
14 Call us: 029 2018 0123`, { name: "Megan Rhys", job: "Head Baker", company: "Bara & Co", email: "megan@baraandco.example", phones: ["+442920180123"] }),
  c("a consultant with a middle name and a long job", `
26 Oliver James Pemberton
14 Regional Director, Northern Europe
20 Kestrel Logistics Group
14 oliver.pemberton@kestrel-group.example
14 +44 7700 900 010
14 +31 6 0000 0010`, { name: "Oliver James Pemberton", job: "Regional Director, Northern Europe", company: "Kestrel Logistics Group", email: "oliver.pemberton@kestrel-group.example", phones: ["+447700900010", "+31600000010"] }),
  c("German, everything on two lines", `
20 Hofgut Sonnenfeld · Ines Wagner · Inhaberin
16 Feldweg 9, 79117 Freiburg · Tel 0761 000123 · hofgut@sonnenfeld.example`, { name: "Ines Wagner", job: "Inhaberin", company: "Hofgut Sonnenfeld", email: "hofgut@sonnenfeld.example", phones: ["+49761000123"], address: "Feldweg 9, 79117 Freiburg" }),
  c("a US realtor with a licence number and two offices' phones", `
30 TASHA GREENE
14 REALTOR
24 Bluebonnet Realty
14 Lic. 0123456
14 Office (512) 555-0101
14 Mobile (512) 555-0102
14 tasha@bluebonnetrealty.example
14 bluebonnetrealty.example/tasha`, { name: "Tasha Greene", job: "Realtor", company: "Bluebonnet Realty", email: "tasha@bluebonnetrealty.example", phones: ["+15125550102", "+15125550101"], website: "bluebonnetrealty.example" }),
  c("no job, a name beside a logo that isn't the site", `
40 MERIDIAN
26 Farah Aziz
14 farah.aziz@mrdn.example
14 020 7946 0321`, { name: "Farah Aziz", company: "MERIDIAN", email: "farah.aziz@mrdn.example", phones: ["+442079460321"] }),
  c("French, a doctor and his hours", `
26 Dr Hugo Blanchard
16 Chirurgien-dentiste
14 Sur rendez-vous
14 21 boulevard Carnot
14 06400 Cannes
14 04 99 00 33 44`, { name: "Dr Hugo Blanchard", job: "Chirurgien-dentiste", phones: ["+33499003344"], address: "21 boulevard Carnot, 06400 Cannes" }),
  c("a charity whose name is a sentence", `
30 Hands Across the Water
22 Patrick Doyle
14 Fundraising Manager
14 patrick@handsacross.example
14 0118 496 0222`, { name: "Patrick Doyle", job: "Fundraising Manager", company: "Hands Across the Water", email: "patrick@handsacross.example", phones: ["+441184960222"] }),
  c("Italian, a lawyer", `
26 Avv. Paolo Ricci
18 Studio Legale Ricci
14 Corso Italia 50, 20122 Milano
14 Tel. 02 0000 0012 - Fax 02 0000 0013
14 paolo.ricci@studiolegalericci.example`, { name: "Paolo Ricci", company: "Studio Legale Ricci", email: "paolo.ricci@studiolegalericci.example", phones: ["+390200000012"], address: "Corso Italia 50, 20122 Milano" }),
  c("a Chinese firm's English side", `
28 Wei Zhang
14 Export Manager
20 Golden Lantern Trading Co., Ltd.
14 wei.zhang@goldenlantern.example
14 Tel +86 755 0000 0012
14 Mobile +86 139 0000 0012`, { name: "Wei Zhang", job: "Export Manager", company: "Golden Lantern Trading Co., Ltd.", email: "wei.zhang@goldenlantern.example", phones: ["+8613900000012", "+8675500000012"] }),
  c("one line that says it all", `
24 Kwame Boateng, Director, Saltmarsh Films Ltd
16 kwame@saltmarshfilms.example, 07700 900 202`, { name: "Kwame Boateng", job: "Director", company: "Saltmarsh Films Ltd", email: "kwame@saltmarshfilms.example", phones: ["+447700900202"] }),
  c("an address and a person with a street's name", `
28 Joanna Hill
14 Marketing Manager
24 Parkway Cycles
14 88 Park Road, Stockport SK1 3XX
14 joanna.hill@parkwaycycles.example`, { name: "Joanna Hill", job: "Marketing Manager", company: "Parkway Cycles", email: "joanna.hill@parkwaycycles.example", address: "88 Park Road, Stockport SK1 3XX" }),
  c("a band: members, no roles", `
40 The Tin Roofs
16 Bookings: Alma Reyes
14 bookings@tinroofs.example
14 07700 900 666`, { company: "The Tin Roofs", email: "bookings@tinroofs.example", phones: ["+447700900666"] }),
  c("an architect's practice, all small and grey", `
18 Studio Ferrow Architects
16 Jonas Ferrow
12 Director
12 17 Weaver Lane, Glasgow G1 1XX
12 0141 496 0017
12 jonas@studioferrow.example
12 studioferrow.example`, { name: "Jonas Ferrow", job: "Director", company: "Studio Ferrow Architects", email: "jonas@studioferrow.example", phones: ["+441414960017"], website: "studioferrow.example", address: "17 Weaver Lane, Glasgow G1 1XX" }),
  c("a recruiter with a headline", `
28 Talent for good
22 Simone Abadi
14 Recruitment Consultant
20 Brightwell People
14 simone.abadi@brightwellpeople.example
14 M: 07700 900 018`, { name: "Simone Abadi", job: "Recruitment Consultant", company: "Brightwell People", email: "simone.abadi@brightwellpeople.example", phones: ["+447700900018"] }),
  c("Austrian, a master's title", `
26 Mag. Elisabeth Huber
14 Steuerberaterin
20 Huber & Partner Steuerberatung GmbH
14 Mariahilfer Straße 1, 1060 Wien, Österreich
14 elisabeth.huber@huberpartner.example
14 Tel: +43 1 000 00 12 DW 15`, { name: "Elisabeth Huber", job: "Steuerberaterin", company: "Huber & Partner Steuerberatung GmbH", email: "elisabeth.huber@huberpartner.example", phones: ["+4310000012"], address: "Mariahilfer Straße 1, 1060 Wien, Österreich" }),
  c("Canadian, two languages for everything", `
26 Chloé Tremblay
14 Directrice des ventes / Sales Director
20 Érablière Nord Inc.
14 chloe.tremblay@erablierenord.example
14 514-555-0144`, { name: "Chloé Tremblay", job: "Directrice des ventes", company: "Érablière Nord Inc.", email: "chloe.tremblay@erablierenord.example", phones: ["+15145550144"] }),
  c("Australian", `
26 Liam O'Connor
14 Site Supervisor
20 Redgum Constructions Pty Ltd
14 m 0491 570 006
14 loconnor@redgumconstructions.example
14 PO Box 12, Fremantle WA 6160, Australia`, { name: "Liam O'Connor", job: "Site Supervisor", company: "Redgum Constructions Pty Ltd", email: "loconnor@redgumconstructions.example", phones: ["+61491570006"], address: "PO Box 12, Fremantle WA 6160, Australia" }),
  c("Spanish, a shop and two owners' first names", `
36 La Espiga
16 Panadería artesana
18 Lucía y Mateo
14 C/ Real 4, 11001 Cádiz
14 956 000 012
14 hola@laespiga.example`, { company: "La Espiga", email: "hola@laespiga.example", phones: ["+34956000012"], address: "C/ Real 4, 11001 Cádiz" }),
  c("a university, a long department", `
20 University of Northmoor
14 School of Earth Sciences
24 Professor Aneta Bielska
14 Chair of Glaciology
14 a.bielska@northmoor.example
14 +44 (0)1632 960 455`, { name: "Prof Aneta Bielska", job: "Chair of Glaciology", company: "University of Northmoor", email: "a.bielska@northmoor.example", phones: ["+441632960455"] }),
  c("sideways: each column a card's half", `
36 FOLD || 24 Hiro Tanabe
14 Paper & packaging || 14 Studio Lead
14 fold.example || 14 hiro@fold.example
14 || 14 +44 7700 900 733`, { name: "Hiro Tanabe", job: "Studio Lead", company: "FOLD", email: "hiro@fold.example", phones: ["+447700900733"], website: "fold.example" }),
  c("a number with an extension", `
24 Bridget Lowe
14 HR Manager
20 Ironbridge Foods plc
14 01952 496 100 ext. 214
14 blowe@ironbridgefoods.example`, { name: "Bridget Lowe", job: "HR Manager", company: "Ironbridge Foods plc", email: "blowe@ironbridgefoods.example", phones: ["+441952496100"] }),
  c("French, a place for a name", `
30 Le Jardin d'Olivia
16 Fleurs & plantes
18 Olivia Renard
14 06 39 98 00 11
14 contact@jardindolivia.example`, { name: "Olivia Renard", company: "Le Jardin d'Olivia", email: "contact@jardindolivia.example", phones: ["+33639980011"] }),
  c("Turkish, a mobile with brackets", `
24 Emre Kaya
14 Satış Uzmanı
20 Kaya Otomotiv San. ve Tic. A.Ş.
14 Cep: 0 (532) 000 00 12
14 emre@kayaotomotiv.example`, { name: "Emre Kaya", job: "Satış Uzmanı", company: "Kaya Otomotiv San. ve Tic. A.Ş.", email: "emre@kayaotomotiv.example", phones: ["+905320000012"] }),
  c("a venture firm: first name only, and an email", `
30 Juniper Capital
26 Saskia
14 Investor
14 saskia@junipercapital.example`, { job: "Investor", company: "Juniper Capital", email: "saskia@junipercapital.example" }),
  c("a card photographed with a receipt behind it", `
24 Marcus Thorne
14 Building Surveyor
20 Thorne Surveys Ltd
14 marcus@thornesurveys.example
14 07700 900 515
12 TOTAL 14.50
12 THANK YOU
12 01/03/2026 12:44`, { name: "Marcus Thorne", job: "Building Surveyor", company: "Thorne Surveys Ltd", email: "marcus@thornesurveys.example", phones: ["+447700900515"] }),
  c("a vet", `
30 Paws & Claws Veterinary Centre
22 Dr Nikhil Rao BVSc MRCVS
14 Veterinary Surgeon
14 01302 496 044
14 nikhil.rao@pawsclaws.example
14 2 Station Road, Doncaster DN1 2XX`, { name: "Dr Nikhil Rao", job: "Veterinary Surgeon", company: "Paws & Claws Veterinary Centre", email: "nikhil.rao@pawsclaws.example", phones: ["+441302496044"], address: "2 Station Road, Doncaster DN1 2XX" }),
  c("a theatre, a woman with two names", `
22 The Old Fire Station Theatre
24 Mary Ann Osei
14 Front of House Manager
14 maryann@oldfirestation.example
14 01865 496 0077`, { name: "Mary Ann Osei", job: "Front of House Manager", company: "The Old Fire Station Theatre", email: "maryann@oldfirestation.example" }),
  c("German, a craftsman", `
30 Schreinerei Ackermann
20 Bernd Ackermann
14 Schreinermeister
14 Dorfstr. 7 | 87561 Oberstdorf
14 Telefon 08322 000 12
14 Mobil 0152 28817386
14 info@schreinerei-ackermann.example`, { name: "Bernd Ackermann", job: "Schreinermeister", company: "Schreinerei Ackermann", email: "info@schreinerei-ackermann.example", phones: ["+4915228817386", "+49832200012"], address: "Dorfstr. 7, 87561 Oberstdorf" }),
  c("a US startup, no titles, dots for everything", `
34 quillbox
22 Dev Malhotra
14 Co-founder & CEO
14 dev@quillbox.example
14 628.555.0108`, { name: "Dev Malhotra", job: "Co-founder & CEO", company: "quillbox", email: "dev@quillbox.example", phones: ["+16285550108"] }),
  c("Portuguese", `
24 Inês Carvalho
14 Gestora de projetos
20 Cortiça & Mar, Lda.
14 +351 912 000 012
14 ines.carvalho@corticaemar.example`, { name: "Inês Carvalho", job: "Gestora de projetos", company: "Cortiça & Mar, Lda.", email: "ines.carvalho@corticaemar.example", phones: ["+351912000012"] }),
  c("a wedding florist with a long site", `
32 Wild Meadow
16 Wedding & Event Florist
20 Poppy Ashdown
14 www.wildmeadowflowers.example
14 poppy@wildmeadowflowers.example
14 07700 900 246`, { name: "Poppy Ashdown", job: "Wedding & Event Florist", company: "Wild Meadow", email: "poppy@wildmeadowflowers.example", phones: ["+447700900246"], website: "wildmeadowflowers.example" }),
  c("a bank, the branch in capitals", `
28 CASTLEGATE BANK
12 BUSINESS BANKING
22 Gareth Llewellyn
14 Relationship Director
14 gareth.llewellyn@castlegate.example
14 T 029 2018 0200
14 M 07700 900 480
12 Castlegate Bank plc is authorised and regulated`, { name: "Gareth Llewellyn", job: "Relationship Director", company: "CASTLEGATE BANK", email: "gareth.llewellyn@castlegate.example", phones: ["+447700900480", "+442920180200"] }),
  c("Spanish, a lawyer with a degree in front", `
22 D. Álvaro Montes Gil
14 Abogado
20 Montes Gil Abogados
14 Paseo de la Castellana 200, 4ª planta
14 28046 Madrid
14 alvaro@montesgil.example
14 910 000 012`, { name: "Álvaro Montes Gil", job: "Abogado", company: "Montes Gil Abogados", email: "alvaro@montesgil.example", phones: ["+34910000012"], address: "Paseo de la Castellana 200, 4ª planta, 28046 Madrid" }),
  c("a driver, a name and a number", `
30 Dave's Taxis
18 07700 900 999
14 24 hours, airports, stations`, { company: "Dave's Taxis", phones: ["+447700900999"] }),
  c("two numbers on a line without signs", `
24 Lydia Fenwick
14 Estate Manager
20 Fenwick Estates Ltd
14 01434 496 001  07700 900 334
14 lydia@fenwickestates.example`, { name: "Lydia Fenwick", job: "Estate Manager", company: "Fenwick Estates Ltd", email: "lydia@fenwickestates.example", phones: ["+447700900334", "+441434496001"] }),
  c("Dutch, the postcode without its space", `
24 Sanne de Vries
14 Accountmanager
20 Waterkant Media
14 Stationsweg 41, 3511ED Utrecht
14 sanne@waterkantmedia.example
14 06 000 000 12`, { name: "Sanne de Vries", job: "Accountmanager", company: "Waterkant Media", email: "sanne@waterkantmedia.example", phones: ["+31600000012"], address: "Stationsweg 41, 3511ED Utrecht" }),
  c("a brand in another alphabet's capitals, and a PhD", `
22 ELENI PAPADAKI, PhD
14 RESEARCH FELLOW
20 INSTITUTE FOR MARINE STUDIES
14 E.PAPADAKI@MARINESTUDIES.EXAMPLE
14 +30 21 0000 0012`, { name: "Eleni Papadaki", job: "Research Fellow", company: "INSTITUTE FOR MARINE STUDIES", email: "e.papadaki@marinestudies.example", phones: ["+302100000012"] }),
  c("a dentist's, the hours beside it", `
26 Bridge Street Dental
20 Fiona Macrae || 12 Mon to Fri 8.30 - 17.30
14 Practice Manager || 12 Sat 9 - 13
14 fiona@bridgestreetdental.example
14 01463 496 010`, { name: "Fiona Macrae", job: "Practice Manager", company: "Bridge Street Dental", email: "fiona@bridgestreetdental.example", phones: ["+441463496010"] }),
  c("a wine merchant", `
30 Tannin & Oak
12 Wine merchants
22 Edmund Carlisle
14 Head of Wholesale
14 edmund@tanninandoak.example
14 Arch 14, Maltby Row, London SE1 3XX
14 +44 20 7946 0714`, { name: "Edmund Carlisle", job: "Head of Wholesale", company: "Tannin & Oak", email: "edmund@tanninandoak.example", phones: ["+442079460714"], address: "Arch 14, Maltby Row, London SE1 3XX" }),
  c("German, a department between", `
22 Stadtwerke Lindau GmbH
16 Kundenservice
20 Petra Schäfer
14 Teamleiterin
14 p.schaefer@stadtwerke-lindau.example
14 Tel. +49 69 90009-555`, { name: "Petra Schäfer", job: "Teamleiterin", company: "Stadtwerke Lindau GmbH", email: "p.schaefer@stadtwerke-lindau.example", phones: ["+496990009555"] }),
  c("French, an artist without a firm", `
28 Camille Fontaine
14 Illustratrice
14 camille@camillefontaine.example
14 07 39 98 00 21
14 @camille.dessine`, { name: "Camille Fontaine", job: "Illustratrice", email: "camille@camillefontaine.example", phones: ["+33739980021"] }),
  c("US, a professor of law in capitals", `
24 REBECCA STONE, J.D.
14 CLINICAL PROFESSOR OF LAW
20 LAKEVIEW LAW SCHOOL
14 RSTONE@LAKEVIEWLAW.EXAMPLE
14 (312) 555-0177
14 25 E. HARBOR DRIVE, CHICAGO, IL 60611`, { name: "Rebecca Stone", job: "Clinical Professor of Law", company: "LAKEVIEW LAW SCHOOL", email: "rstone@lakeviewlaw.example", phones: ["+13125550177"], address: "25 E. HARBOR DRIVE, CHICAGO, IL 60611" }),
  c("a printer's card with its own strapline in a name's shape", `
30 Halcyon Print
16 Ink On Paper
22 Gwen Abbot
14 Production Manager
14 gwen@halcyonprint.example`, { name: "Gwen Abbot", job: "Production Manager", company: "Halcyon Print", email: "gwen@halcyonprint.example" }),
  c("an email that isn't the name's", `
24 Robert Ingleby
14 Chairman
20 Ingleby Holdings Ltd
14 bob@inglebyholdings.example
14 07700 900 612`, { name: "Robert Ingleby", job: "Chairman", company: "Ingleby Holdings Ltd", email: "bob@inglebyholdings.example", phones: ["+447700900612"] }),
  c("a person whose firm has another's name", `
24 Anita Desai
14 Accounts Manager
22 Thomas Cole & Sons
14 anita@thomascole.example
14 0114 496 0333`, { name: "Anita Desai", job: "Accounts Manager", company: "Thomas Cole & Sons", email: "anita@thomascole.example", phones: ["+441144960333"] }),
  c("no email, a firm with a man's name", `
24 Thomas Cole
20 Joan Petty
14 Seamstress
14 0114 496 0334`, { phones: ["+441144960334"] }),
  c("Danish", `
24 Søren Holm
14 Indkøbschef
20 Nordhavn Møbler ApS
14 soren.holm@nordhavnmobler.example
14 Tlf. +45 32 00 00 12`, { name: "Søren Holm", company: "Nordhavn Møbler ApS", email: "soren.holm@nordhavnmobler.example", phones: ["+4532000012"] }),
];
