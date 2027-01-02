/** The texts of the page, `%s` is an address */
export interface PageTexts {
    /** Headlines */
    isSlave: string;
    isWaiting: string;
    hasEnded: string;
    noService: string;
    /** Below the headline */
    runsThere: string;
    goesOnThere: string;
    needsService: string;
    canTakeOver: string;
    isCopying: string;
    /** The button */
    open: string;
    /** At the end */
    hint: string;
}

const en: PageTexts = {
    isSlave: 'This is the slave of a redundant pair',
    isWaiting: 'ioBroker does not run here yet',
    hasEnded: 'ioBroker does not run here anymore',
    noService: 'ioBroker cannot start here',
    runsThere: 'ioBroker runs on the other host %s.',
    goesOnThere: 'The redundant pair has ended, and the other host %s goes on alone.',
    needsService: 'The service iobroker-redundancy does not run on this host. It is needed for the redundant pair.',
    canTakeOver: 'This host has all data and can take over at any time.',
    isCopying: 'This host cannot take over yet, it does not have all data.',
    open: 'Open admin',
    hint: 'This page changes by itself.',
};

/** The texts in all languages of ioBroker */
export const PAGE_TEXTS: Record<ioBroker.Languages, PageTexts> = {
    en,
    de: {
        isSlave: 'Das ist der Slave eines redundanten Paars',
        isWaiting: 'ioBroker läuft hier noch nicht',
        hasEnded: 'ioBroker läuft hier nicht mehr',
        noService: 'ioBroker kann hier nicht starten',
        runsThere: 'ioBroker läuft auf dem anderen Host %s.',
        goesOnThere: 'Das redundante Paar ist aufgelöst, der andere Host %s arbeitet allein weiter.',
        needsService: 'Der Dienst iobroker-redundancy läuft auf diesem Host nicht. Das redundante Paar braucht ihn.',
        canTakeOver: 'Dieser Host hat alle Daten und kann jederzeit übernehmen.',
        isCopying: 'Dieser Host kann noch nicht übernehmen, er hat noch nicht alle Daten.',
        open: 'Admin öffnen',
        hint: 'Diese Seite ändert sich von selbst.',
    },
    ru: {
        isSlave: 'Это резерв резервированной пары',
        isWaiting: 'ioBroker здесь ещё не работает',
        hasEnded: 'ioBroker здесь больше не работает',
        noService: 'ioBroker не может здесь запуститься',
        runsThere: 'ioBroker работает на другом хосте %s.',
        goesOnThere: 'Резервированная пара разъединена, другой хост %s продолжает работать один.',
        needsService: 'Служба iobroker-redundancy на этом хосте не запущена. Она нужна резервированной паре.',
        canTakeOver: 'На этом хосте есть все данные, он может в любой момент взять работу на себя.',
        isCopying: 'Этот хост пока не может взять работу на себя, на нём ещё не все данные.',
        open: 'Открыть admin',
        hint: 'Эта страница обновляется сама.',
    },
    uk: {
        isSlave: 'Це резерв резервованої пари',
        isWaiting: 'ioBroker тут ще не працює',
        hasEnded: 'ioBroker тут більше не працює',
        noService: 'ioBroker не може тут запуститися',
        runsThere: 'ioBroker працює на іншому хості %s.',
        goesOnThere: 'Резервовану пару роз’єднано, інший хост %s продовжує працювати сам.',
        needsService: 'Служба iobroker-redundancy на цьому хості не запущена. Вона потрібна резервованій парі.',
        canTakeOver: 'На цьому хості є всі дані, він може будь-якої миті взяти роботу на себе.',
        isCopying: 'Цей хост поки не може взяти роботу на себе, на ньому ще не всі дані.',
        open: 'Відкрити admin',
        hint: 'Ця сторінка оновлюється сама.',
    },
    es: {
        isSlave: 'Este es el esclavo de un par redundante',
        isWaiting: 'ioBroker todavía no funciona aquí',
        hasEnded: 'ioBroker ya no funciona aquí',
        noService: 'ioBroker no puede iniciarse aquí',
        runsThere: 'ioBroker funciona en el otro host %s.',
        goesOnThere: 'El par redundante se ha disuelto y el otro host %s sigue trabajando solo.',
        needsService: 'El servicio iobroker-redundancy no funciona en este host. El par redundante lo necesita.',
        canTakeOver: 'Este host tiene todos los datos y puede tomar el relevo en cualquier momento.',
        isCopying: 'Este host todavía no puede tomar el relevo, no tiene todos los datos.',
        open: 'Abrir admin',
        hint: 'Esta página se actualiza sola.',
    },
    fr: {
        isSlave: 'Ceci est l’esclave d’une paire redondante',
        isWaiting: 'ioBroker ne fonctionne pas encore ici',
        hasEnded: 'ioBroker ne fonctionne plus ici',
        noService: 'ioBroker ne peut pas démarrer ici',
        runsThere: 'ioBroker fonctionne sur l’autre hôte %s.',
        goesOnThere: 'La paire redondante est dissoute, l’autre hôte %s continue seul.',
        needsService: 'Le service iobroker-redundancy ne fonctionne pas sur cet hôte. La paire redondante en a besoin.',
        canTakeOver: 'Cet hôte a toutes les données et peut prendre le relais à tout moment.',
        isCopying: 'Cet hôte ne peut pas encore prendre le relais, il n’a pas toutes les données.',
        open: 'Ouvrir admin',
        hint: 'Cette page se met à jour toute seule.',
    },
    it: {
        isSlave: 'Questo è lo slave di una coppia ridondante',
        isWaiting: 'ioBroker non è ancora attivo qui',
        hasEnded: 'ioBroker non è più attivo qui',
        noService: 'ioBroker non può avviarsi qui',
        runsThere: 'ioBroker è attivo sull’altro host %s.',
        goesOnThere: 'La coppia ridondante è sciolta, l’altro host %s continua da solo.',
        needsService:
            'Il servizio iobroker-redundancy non è attivo su questo host. La coppia ridondante ne ha bisogno.',
        canTakeOver: 'Questo host ha tutti i dati e può subentrare in qualsiasi momento.',
        isCopying: 'Questo host non può ancora subentrare, non ha tutti i dati.',
        open: 'Apri admin',
        hint: 'Questa pagina si aggiorna da sola.',
    },
    nl: {
        isSlave: 'Dit is de slave van een redundant paar',
        isWaiting: 'ioBroker draait hier nog niet',
        hasEnded: 'ioBroker draait hier niet meer',
        noService: 'ioBroker kan hier niet starten',
        runsThere: 'ioBroker draait op de andere host %s.',
        goesOnThere: 'Het redundante paar is opgeheven, de andere host %s gaat alleen verder.',
        needsService: 'De service iobroker-redundancy draait niet op deze host. Het redundante paar heeft die nodig.',
        canTakeOver: 'Deze host heeft alle gegevens en kan op elk moment overnemen.',
        isCopying: 'Deze host kan nog niet overnemen, hij heeft nog niet alle gegevens.',
        open: 'Admin openen',
        hint: 'Deze pagina wordt vanzelf bijgewerkt.',
    },
    pl: {
        isSlave: 'To jest slave pary redundantnej',
        isWaiting: 'ioBroker jeszcze tu nie działa',
        hasEnded: 'ioBroker już tu nie działa',
        noService: 'ioBroker nie może się tu uruchomić',
        runsThere: 'ioBroker działa na drugim hoście %s.',
        goesOnThere: 'Para redundantna została rozwiązana, drugi host %s działa dalej sam.',
        needsService: 'Usługa iobroker-redundancy nie działa na tym hoście. Para redundantna jej potrzebuje.',
        canTakeOver: 'Ten host ma wszystkie dane i może w każdej chwili przejąć pracę.',
        isCopying: 'Ten host nie może jeszcze przejąć pracy, nie ma wszystkich danych.',
        open: 'Otwórz admin',
        hint: 'Ta strona aktualizuje się sama.',
    },
    pt: {
        isSlave: 'Este é o escravo de um par redundante',
        isWaiting: 'O ioBroker ainda não funciona aqui',
        hasEnded: 'O ioBroker já não funciona aqui',
        noService: 'O ioBroker não pode iniciar aqui',
        runsThere: 'O ioBroker funciona no outro host %s.',
        goesOnThere: 'O par redundante foi dissolvido e o outro host %s continua sozinho.',
        needsService: 'O serviço iobroker-redundancy não funciona neste host. O par redundante precisa dele.',
        canTakeOver: 'Este host tem todos os dados e pode assumir a qualquer momento.',
        isCopying: 'Este host ainda não pode assumir, não tem todos os dados.',
        open: 'Abrir admin',
        hint: 'Esta página atualiza-se sozinha.',
    },
    'zh-cn': {
        isSlave: '这是冗余对的从机',
        isWaiting: 'ioBroker 尚未在此运行',
        hasEnded: 'ioBroker 不再在此运行',
        noService: 'ioBroker 无法在此启动',
        runsThere: 'ioBroker 正在另一台主机 %s 上运行。',
        goesOnThere: '冗余对已解除，另一台主机 %s 独自继续运行。',
        needsService: '此主机上的 iobroker-redundancy 服务未运行。冗余对需要它。',
        canTakeOver: '此主机已有全部数据，可以随时接管。',
        isCopying: '此主机尚未拥有全部数据，暂时无法接管。',
        open: '打开 admin',
        hint: '此页面会自动更新。',
    },
};
