import type { LegalText } from "./types";

// The English text of privacy.nl.ts, article by article. Change one and change the other.
export const privacyEn: LegalText = {
  title: "Privacy statement",
  summary:
    "Which personal data we process when you visit or use hackmywebsite.ai, why, for how long, with whom we share it and which rights you have.",
  articles: [
    {
      title: "Who is responsible",
      clauses: [
        "hackmywebsite.ai is a service of Nerd B.V., established in Almere, the Netherlands, and registered with the Dutch Chamber of Commerce under number 97323284. Nerd B.V. is the controller for the processing described in this statement. 'We' and 'us' mean Nerd B.V.",
        "For questions about privacy or to exercise a right, mail info@hackmywebsite.ai or call (+31) 6 10 71 26 55. We have not appointed a data protection officer, because we are not required to.",
      ],
    },
    {
      title: "Two roles",
      clauses: [
        "For the data of our customers, of visitors to the site and of people who report something to us, we are the controller. That is what this statement is about.",
        "During a test our agents can come across personal data that is on the tested website, for example of our customer's customers. Our customer is responsible for that data and we are a processor. The arrangements for it are in the data processing agreement, which is part of the agreement with the customer. If you are a data subject of a tested website, the owner of that website is the one to ask.",
      ],
    },
    {
      title: "Which data we process and why",
      clauses: [
        {
          text: "We process only what is needed for the purpose we received it for. For each purpose the table says which data it is, on which legal basis of the GDPR we process it and how long we keep it.",
          table: {
            head: ["Purpose", "Data", "Legal basis", "Retention"],
            rows: [
              [
                "Account and sign-in",
                "Email address, the name we derive from your email address, your language, the moments you sign in, the moment you last used the portal, your IP address and the type of browser. We use no passwords: you sign in with a link or a code in an email.",
                "Performance of the contract",
                "As long as your account exists. When the account is deleted, name and email address are erased.",
              ],
              [
                "Showing that a test was permitted",
                "The domain name, the proof that you control it, an authorisation you upload, the statement you accept with every test, and with these the moment, your IP address and the type of browser.",
                "Legitimate interest: being able to show, also afterwards and to third parties, that a test was run with permission",
                "Until two years after the account is deleted",
              ],
              [
                "Payments and invoices",
                "Name or company name, billing address and country, VAT number, amounts, payments, refunds and invoices. We do not see or keep card details: Stripe processes those.",
                "Performance of the contract and the statutory tax retention duty",
                "Seven years",
              ],
              [
                "Running tests and showing progress",
                "The address of the tested website, the findings (title, severity, status and location), the progress messages of the agents and a log of the requests our scanner made (time, method, host, path without parameters, status code). That log never holds the content of a request, a cookie or an authorisation header.",
                "Performance of the contract",
                "Findings and progress: up to 90 days after the end of the test. The full request log: 90 days. Its summary: two years.",
              ],
              [
                "Delivering the report",
                "The encrypted report, your public report key and your encrypted private key, and the moments a report was opened, with IP address and type of browser. The report is encrypted with your key: we cannot read it.",
                "Performance of the contract",
                "The report: up to 90 days after the end of the test; after that it is erased automatically. You can have it erased earlier. Expired delivery codes: 90 days.",
              ],
              [
                "Email and notifications",
                "Your email address, the subject and the delivery status of messages we send you. We erase the content of a message as soon as it has been sent.",
                "Performance of the contract",
                "180 days",
              ],
              [
                "Security and preventing abuse",
                "A log of actions in your account and of actions by our staff, with the moment, IP address and type of browser, and counters that stop too many requests in a short time.",
                "Legitimate interest: securing the service and our customers and being able to investigate abuse",
                "Two years",
              ],
              [
                "Reports from third parties about our scan traffic",
                "Of the reporter: name and email address, the IP address and the target the report is about, the report itself and what we did with it.",
                "Legitimate interest and our obligations towards our hosting provider to log such reports",
                "Two years",
              ],
              [
                "Contact",
                "What you mail us or tell us on the phone, and your contact details.",
                "Legitimate interest: being able to answer your question",
                "Until one year after the last contact, unless the message belongs to one of the purposes above",
              ],
              [
                "Questions in the chat",
                "The questions you ask and the answers you get. If you are signed in, also the package, the status, the website and the date of your latest tests. An AI model writes the answers. Before a question goes there, we mask email addresses, keys and tokens in it.",
                "Legitimate interest: being able to answer your question right away",
                "We do not store the conversation. It is in your browser until you close or reload the page.",
              ],
              [
                "Seeing where visitors come from",
                "Counts per day of how many visits came from which site, search engine or advertisement, and on which public page they began. A count holds no IP address, no browser and no visitor. Of a new account we keep through which advertisement or site its sign-up came. If you agreed to the statistics cookies, Google Analytics also receives which public pages you view; the cookie statement says how.",
                "The counts and the origin of an account: legitimate interest, knowing which advertisements and sites bring customers. Google Analytics: your consent, which you can withdraw at any time",
                "The counts hold no personal data and are kept. The origin of an account: as long as the account exists. Google Analytics: 14 months at most.",
              ],
              [
                "The referral programme",
                "Of a referrer: name and email address, the referral links, the clicks on them (moment and type of browser, and a keyed hash of the IP address), the accounts and tests attributed, the fee due and the payout records (amount, date, method and reference). Of a customer who came in through a referral link: the referrer through which the account came, and the moments of the first paid test.",
                "Performance of the agreement with the referrer; for the attribution of a new account, the legitimate interest of rewarding the referrer who brought the customer",
                "For the duration of the referral programme and as long as needed for the payout and accounting records.",
              ],
            ],
          },
        },
        "We do not use your data to show you advertisements, we do not sell it and we do not build profiles of you.",
        "We need the data for your account, for payments and for the proof that a test is permitted in order to deliver the service. If you do not provide it, we cannot run a test for you.",
      ],
    },
    {
      title: "With whom we share data",
      clauses: [
        {
          text: "We engage the following parties. They receive only what they need for their task.",
          table: {
            head: ["Party", "What for", "What they receive", "Country"],
            rows: [
              ["LeaseWeb Netherlands B.V.", "The server that holds the portal, the database and the reports", "All data we store, on a server in Amsterdam", "The Netherlands"],
              ["Stripe Payments Europe, Ltd.", "Payments, invoices and the VAT calculation", "Email address, name, billing address, VAT number, amounts, and for a single test the name of the package and the tested domain name", "Ireland"],
              ["Resend, Inc.", "Sending email, such as sign-in links, report codes and notifications", "Your email address and the content of the message", "United States"],
              ["Continuum AI Pte. Ltd. (OrcaRouter)", "The AI models the testing agents run on", "The address of the tested website and the responses that website gives during the test. No account data.", "Singapore"],
              ["Hangzhou DeepSeek Artificial Intelligence Co., Ltd. (DeepSeek)", "The AI models that write the text of the report and answer questions in the chat", "For the report: the address of the tested website and the findings, after email addresses, keys and tokens in them have been masked. No account data. For the chat: your questions and the answers to them, masked in the same way, and if you are signed in the package, the status, the website and the date of your latest tests. We do not send your name, email address or IP address along.", "China"],
              ["Google Ireland Limited (Google Analytics)", "Statistics of visits to the public pages, only after your consent", "Which public pages your browser views, with the campaign of an advertisement when the address carries one, an identifier of your browser from a cookie, and the kind of device and browser. Google Analytics does not store your IP address. No account data, and no page of the portal or address of a report.", "Ireland"],
            ],
          },
        },
        "If we receive a report about our scan traffic, or our hosting provider asks for it, we may show the reporter or the hosting provider that the test was permitted. For that we share the domain name, the time of the test and the proof of the authorisation, and no more than is needed.",
        "We give data to the police, the public prosecutor or a supervisory authority when the law requires us to.",
        "In a merger or acquisition of (part of) our business, data may pass to the successor, which remains bound by this statement.",
      ],
    },
    {
      title: "Data outside the European Economic Area",
      clauses: [
        "Our own server is in the Netherlands. Resend, OrcaRouter and DeepSeek are established outside the European Economic Area, and Stripe and Google may pass data on to their parent companies in the United States.",
        "A transfer to a country without an adequacy decision of the European Commission takes place only on the basis of a transfer mechanism of Chapter V of the GDPR, as a rule the European Commission's standard contractual clauses. You can ask us which safeguard applies to which party.",
      ],
    },
    {
      title: "How we secure data",
      clauses: [
        {
          text: "We take appropriate technical and organisational measures. The main ones:",
          items: [
            "Connections to the site and the portal are encrypted.",
            "A report is encrypted with a key that was made in your browser. We keep only the encrypted version and cannot read the report. The short list of findings in the portal (title, severity, status and location) and the progress messages are not sealed in that way.",
            "We keep sign-in links, sign-in codes, report codes and access tokens only as a hash, not in readable form.",
            "Staff have access according to their role, sign in with a second factor, and their actions are logged.",
            "The systems that run the tests have no access to the customer database and do not know which customer a test belongs to.",
            "The report masks passwords, tokens, keys and email addresses that were seen during a test.",
          ],
        },
        "No security is perfect. If we discover a breach that puts you at risk, we report it to you and to the Dutch Data Protection Authority as the GDPR requires.",
      ],
    },
    {
      title: "Your rights",
      clauses: [
        {
          text: "You have the right to:",
          items: [
            "see which data of yours we process;",
            "have incorrect data corrected;",
            "have your data erased;",
            "have the processing restricted;",
            "object to processing that rests on our legitimate interest;",
            "receive your data in a common format or have it transferred.",
          ],
        },
        "You delete your account yourself in the portal, on the Account page. The deletion takes effect seven days after your request, and until then you can withdraw it. What we still keep after deletion, and for how long, is in article 3.",
        "Mail any other request to info@hackmywebsite.ai. We respond within one month. We may ask you to confirm that the request comes from you, for example by signing in.",
        "Data that the law requires us to keep, such as invoices, or that we need in order to show that a test was permitted, cannot be erased before the periods in article 3 have passed.",
        "If you disagree with how we handle your data, we would like to hear it from you first. You can also lodge a complaint with the Dutch Data Protection Authority (autoriteitpersoonsgegevens.nl) or with the authority in your own country.",
      ],
    },
    {
      title: "Automated decisions",
      clauses: [
        "Our tests are run by AI agents. They take no decisions about people. We take no decisions with legal effect for you that rest on automated processing alone: blocking an account or a domain is always done by a member of staff.",
      ],
    },
    {
      title: "Who the service is for",
      clauses: ["hackmywebsite.ai is meant for businesses and professionals. The service is not aimed at people under 18 and we do not knowingly process their data."],
    },
    {
      title: "Changes",
      clauses: [
        "We change this statement when our service or the law changes. The top of the page shows which version you are reading and since when it applies. We tell customers about a far-reaching change by email or in the portal.",
      ],
    },
  ],
};
