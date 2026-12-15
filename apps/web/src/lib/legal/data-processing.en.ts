import type { LegalText } from "./types";

// The English text of data-processing.nl.ts, article by article. Change one and change the other.
export const dataProcessingEn: LegalText = {
  title: "Data processing agreement",
  summary:
    "The arrangements for personal data that is on the tested website and that our agents may come across during a test. The customer stays responsible for it; we process it only to run the test.",
  preamble: [
    "This data processing agreement is an agreement as meant in Article 28(3) of the General Data Protection Regulation (GDPR) between the Customer, as controller, and Nerd B.V. (hereafter: Nerd), as processor. It is part of the Agreement and is concluded when the Customer accepts the General terms and conditions. It needs no signature.",
    "Capitalised terms have the meaning the General terms and conditions give them. Terms of the GDPR, such as personal data, processing, data subject and personal data breach, have the meaning the GDPR gives them.",
  ],
  articles: [
    {
      title: "What this agreement applies to",
      clauses: [
        "This data processing agreement applies to the personal data Nerd processes on behalf of the Customer when running a Test: data that is on the Target Website or that the Target Website reveals during the Test (hereafter: Test Data).",
        "It does not apply to data for which Nerd itself is the controller, such as the data of the Account, of payments and of the proof that a Test is permitted. The Privacy statement covers those.",
      ],
    },
    {
      title: "The processing",
      clauses: [
        "Purpose: running the Test the Customer orders, verifying the findings and producing and delivering the Report.",
        "Nature: the Agents send requests to the Target Website and read the responses. Those responses may contain personal data. They are processed by the Agents and the AI models these run on, recorded as evidence of a finding where needed, and shown masked in the Report.",
        "Types of personal data: the data the Target Website holds or reveals. Nerd does not know in advance which data that is. It may include names, contact details, account data, order and payment data and content that users have posted.",
        "Categories of data subjects: the users, customers, staff and other relations of the Customer whose data is on the Target Website.",
        "Duration: the duration of the Test and the retention periods of article 10.",
        "If the Target Website holds special categories of personal data, data about criminal convictions or data of children, the Customer tells Nerd before ordering a Test. In that case Nerd advises having a test environment without real data tested.",
      ],
    },
    {
      title: "Instructions of the Customer",
      clauses: [
        "Nerd processes the Test Data only on documented instructions of the Customer. The Agreement, the order of a Test and the Testing authorisation are those instructions.",
        "If a statutory provision requires Nerd to process Test Data in another way, Nerd tells the Customer beforehand, unless the law forbids that.",
        "Nerd tells the Customer if, in Nerd's opinion, an instruction infringes the GDPR.",
        "Nerd instructs the Agents not to retrieve more personal data than is needed to demonstrate a vulnerability, to work with their own test data where possible and to mask personal data in the evidence and in the Report.",
        "Nerd does not use the Test Data for purposes of its own and does not use it to train AI models.",
      ],
    },
    {
      title: "Confidentiality",
      clauses: [
        "Nerd keeps the Test Data confidential. The persons who may have access to Test Data under Nerd's responsibility are bound to confidentiality.",
        "This duty does not apply in so far as the law or a court order requires Nerd to disclose data.",
      ],
    },
    {
      title: "Security",
      clauses: [
        "Nerd takes appropriate technical and organisational measures to secure the Test Data, taking into account the state of the art, the costs and the risks. The measures at the time this agreement is concluded are in article 13.",
        "Nerd may change the measures, as long as the level of security does not drop as a result.",
      ],
    },
    {
      title: "Sub-processors",
      clauses: [
        "The Customer gives Nerd general authorisation to engage sub-processors. The sub-processors at the time this agreement is concluded are in article 14.",
        "Nerd imposes obligations on every sub-processor that are equivalent to those in this data processing agreement and remains responsible towards the Customer for what the sub-processor does.",
        "If Nerd wants to add or replace a sub-processor, Nerd announces this at least 14 days in advance by changing the list on this page and informing the Customer by email or in the Portal.",
        "The Customer may object on reasonable grounds within those 14 days. If the parties find no solution, the Customer may terminate the Agreement. In that case Nerd refunds the purchased Credit that has not been used.",
      ],
    },
    {
      title: "Transfers outside the European Economic Area",
      clauses: [
        "Some of the sub-processors in article 14 are established outside the European Economic Area. The Customer agrees to the transfer of Test Data to those sub-processors.",
        "A transfer to a country without an adequacy decision of the European Commission takes place only on the basis of a transfer mechanism of Chapter V of the GDPR, as a rule the European Commission's standard contractual clauses.",
        "If the Customer does not want Test Data to be processed outside the European Economic Area, the Customer has a test environment without real personal data tested, or refrains from the Test.",
      ],
    },
    {
      title: "Assistance to the Customer",
      clauses: [
        "If Nerd receives a request from a data subject that concerns Test Data, Nerd forwards it to the Customer and does not handle it itself.",
        "Nerd helps the Customer, in so far as reasonably possible and given the nature of the processing, with answering requests from data subjects, with a data protection impact assessment and with consulting the supervisory authority.",
        "If the assistance asks more than may reasonably be expected of a processor without payment, Nerd may charge reasonable costs for it. Nerd states those costs beforehand.",
      ],
    },
    {
      title: "Personal data breaches",
      clauses: [
        "Nerd reports a breach concerning Test Data at Nerd or at a sub-processor to the Customer without undue delay, and no later than 48 hours after Nerd discovered the breach.",
        {
          text: "The report contains, in so far as known:",
          items: [
            "the nature of the breach and, where possible, the categories and numbers of data subjects and data;",
            "the likely consequences;",
            "the measures Nerd has taken or proposes;",
            "whom the Customer can contact for more information.",
          ],
        },
        "The Customer decides whether the breach must be reported to the supervisory authority or to data subjects, and makes those reports itself.",
        "A vulnerability that Nerd finds in the Target Website during a Test is a finding and not a breach at Nerd. It is for the Customer to assess whether that vulnerability, or earlier abuse of it by others, is a breach the Customer must report.",
      ],
    },
    {
      title: "Retention and erasure",
      clauses: [
        "Nerd keeps the working files of a Test, such as the raw responses of the Target Website and the working notes of the Agents, no longer than is needed to produce and verify the Report and to answer questions about it, and at most 90 days after the end of the Test.",
        "The Report is kept encrypted with the Customer's key. Nerd cannot read it. The Report and the list of findings stay available in the Account until 90 days after the end of the Test, so that the Customer can consult them and a next Test can build on them. After that Nerd erases them automatically.",
        "If the Customer asks for a Report or the findings of a Test to be erased earlier, Nerd does so within 30 days.",
        "When the Account is deleted, Nerd erases the Tests, the findings and the Reports. After that Nerd keeps only what the Privacy statement names, such as the proof of the authorisation and the summary of the scan traffic. That data holds no Test Data.",
        "A statutory retention duty takes precedence over this article.",
      ],
    },
    {
      title: "Audit",
      clauses: [
        "On request Nerd gives the Customer the information needed to show that Nerd complies with this data processing agreement.",
        "If that information is reasonably not enough, the Customer may have an audit carried out at most once a year by an independent expert who is bound to confidentiality. The Customer announces the audit at least 30 days in advance and bears its costs, including Nerd's reasonable costs.",
        "The audit does not disturb the service more than necessary and gives no access to data of other customers.",
      ],
    },
    {
      title: "Liability and term",
      clauses: [
        "The limitation of liability of the General terms and conditions also applies to this data processing agreement. Each party bears the fines a supervisory authority imposes on it.",
        "This data processing agreement applies as long as Nerd processes Test Data for the Customer.",
        "Where this data processing agreement departs from the General terms and conditions, this data processing agreement takes precedence on the subject of personal data.",
      ],
    },
    {
      title: "Security measures",
      clauses: [
        {
          text: "At the time this agreement is concluded the following measures apply:",
          items: [
            "Connections to the site and the Portal are encrypted with TLS, and browsers are required to use that encrypted connection.",
            "The Report is encrypted with a key that was made in the Customer's browser. The server keeps only the encrypted version and the public key.",
            "Sign-in links, delivery codes and access tokens are kept only as a hash.",
            "Staff have access according to their role and sign in with a mandatory second factor. Actions involving money above a threshold need a second member of staff.",
            "Actions of staff and the viewing of customer data are recorded in a log.",
            "The systems that run Tests have no access to the customer database and receive no data about who the Customer is.",
            "The log of scan traffic holds no content of requests, no cookies and no authorisation headers.",
            "Passwords, tokens, keys and email addresses are masked in the Report, and also before findings go to the model that writes the text of the Report.",
            "Requests are limited to counter abuse of the sign-in, delivery and ordering functions.",
            "Backups of the database are made and kept for 14 days.",
          ],
        },
      ],
    },
    {
      title: "Sub-processors",
      clauses: [
        {
          text: "At the time this agreement is concluded Nerd engages the following sub-processors for Test Data:",
          table: {
            head: ["Sub-processor", "Task", "Which Test Data", "Country"],
            rows: [
              ["LeaseWeb Netherlands B.V.", "The server that holds the Portal, the findings and the encrypted Reports", "The findings and the encrypted Report", "The Netherlands"],
              ["Continuum AI Pte. Ltd. (OrcaRouter)", "The AI models the Agents run on", "The responses of the Target Website that an Agent processes during the Test", "Singapore"],
              ["Hangzhou DeepSeek Artificial Intelligence Co., Ltd. (DeepSeek)", "The AI model that writes the text of the Report", "The findings, after email addresses, keys and tokens in them have been masked", "China"],
            ],
          },
        },
        "OrcaRouter may forward requests to the provider of the chosen model. That provider then processes the data under OrcaRouter's responsibility.",
      ],
    },
  ],
};
