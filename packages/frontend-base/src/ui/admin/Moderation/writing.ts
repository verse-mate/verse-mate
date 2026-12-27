interface Message {
  subject: string;
  body: (name: string) => string;
}

const MESSAGES: Record<string, Message> = {
  en: {
    subject: "From the VerseMate team",
    body: (name) => `Hi ${name},

We’re people from the VerseMate team, and we read something you wrote there. It sounded really heavy. We care about you, and we want you to be safe.

If you’re in immediate danger, or you might hurt yourself, please call your local emergency number now. In the US you can call or text 988, free, day and night. In other countries, https://findahelpline.com shows who you can call or chat with for free.

If there’s someone near you that you trust, tell them how you are today.

You don’t have to explain anything to us. If you’d like to write back, someone from our team will read it. VerseMate is not an emergency service, so please don’t wait for our answer if you need help now.

You’re not alone.

The VerseMate team`,
  },
  pt: {
    subject: "Da equipe do VerseMate",
    body: (name) => `Olá, ${name},

Somos pessoas da equipe do VerseMate e lemos algo que você escreveu lá. Pareceu muito pesado. A gente se importa com você e quer que você fique em segurança.

Se você está em perigo agora, ou pode se machucar, ligue já para o número de emergência do seu país. Nos Estados Unidos, ligue ou mande mensagem para 988, de graça, dia e noite. Em outros países, https://findahelpline.com mostra para quem ligar ou escrever de graça.

Se há alguém de confiança perto de você, conte hoje como você está.

Você não precisa explicar nada para nós. Se quiser responder, alguém da equipe vai ler. O VerseMate não é um serviço de emergência, então não espere a nossa resposta se precisar de ajuda agora.

Você não está só.

A equipe do VerseMate`,
  },
  es: {
    subject: "Del equipo de VerseMate",
    body: (name) => `Hola, ${name}:

Somos personas del equipo de VerseMate y leímos algo que escribiste allí. Sonaba muy pesado. Nos importas y queremos que estés a salvo.

Si estás en peligro ahora, o podrías hacerte daño, llama ya al número de emergencias de tu país. En Estados Unidos puedes llamar o escribir al 988, gratis, de día y de noche. En otros países, https://findahelpline.com muestra a quién puedes llamar o escribir gratis.

Si tienes cerca a alguien de confianza, cuéntale hoy cómo estás.

No tienes que explicarnos nada. Si quieres responder, alguien del equipo lo leerá. VerseMate no es un servicio de emergencia, así que no esperes nuestra respuesta si necesitas ayuda ahora.

No estás solo ni sola.

El equipo de VerseMate`,
  },
  fr: {
    subject: "De la part de l’équipe VerseMate",
    body: (name) => `Bonjour ${name},

Nous sommes des personnes de l’équipe VerseMate, et nous avons lu quelque chose que vous y avez écrit. Cela semblait très lourd à porter. Vous comptez pour nous, et nous voulons que vous soyez en sécurité.

Si vous êtes en danger immédiat, ou si vous risquez de vous faire du mal, appelez tout de suite le numéro d’urgence de votre pays. Aux États-Unis, vous pouvez appeler le 988 ou lui envoyer un message, gratuitement, jour et nuit. Ailleurs, https://findahelpline.com indique qui appeler ou à qui écrire gratuitement.

S’il y a près de vous quelqu’un en qui vous avez confiance, dites-lui aujourd’hui comment vous allez.

Vous n’avez rien à nous expliquer. Si vous voulez répondre, quelqu’un de l’équipe vous lira. VerseMate n’est pas un service d’urgence : n’attendez pas notre réponse si vous avez besoin d’aide maintenant.

Vous n’êtes pas seul·e.

L’équipe VerseMate`,
  },
  de: {
    subject: "Vom VerseMate-Team",
    body: (name) => `Hallo ${name},

wir sind Menschen aus dem VerseMate-Team und haben etwas gelesen, das du dort geschrieben hast. Es klingt sehr schwer. Du bist uns wichtig, und wir möchten, dass du sicher bist.

Wenn du in unmittelbarer Gefahr bist oder dir etwas antun könntest, ruf bitte jetzt den Notruf in deinem Land an, in Deutschland 112. In den USA erreichst du rund um die Uhr kostenlos die 988, per Anruf oder SMS. Für andere Länder zeigt https://findahelpline.com, wen du kostenlos anrufen oder anschreiben kannst.

Wenn jemand in deiner Nähe ist, dem du vertraust, sag dieser Person heute, wie es dir geht.

Du musst uns nichts erklären. Wenn du antworten möchtest, liest es jemand aus unserem Team. VerseMate ist kein Notfalldienst, also warte bitte nicht auf unsere Antwort, wenn du jetzt Hilfe brauchst.

Du bist nicht allein.

Das VerseMate-Team`,
  },
};

const messageIn = (language: string | null) =>
  MESSAGES[language?.slice(0, 2).toLowerCase() ?? "en"] ?? MESSAGES.en;

export function messageTo(name: string, language: string | null) {
  const { subject, body } = messageIn(language);
  return { subject, body: body(name) };
}

export function mailTo(email: string, message: ReturnType<typeof messageTo>) {
  const subject = encodeURIComponent(message.subject);
  const body = encodeURIComponent(message.body.replace(/\n/g, "\r\n"));
  return `mailto:${encodeURIComponent(email).replace("%40", "@")}?subject=${subject}&body=${body}`;
}
