/**
 * Tool messages are written for assistants and talk about "the user". This rewrites them to talk to the person. The
 * website uses it too.
 */
export const toYou = (text: string) =>
  text
    .replace(/^[a-z_]+: /, '')
    .replace(/ \((?:R|D)\d+\)| \(ORD-\w+\)/g, '')
    .replace(/ Ask the user which one, then call .*$/, ' Which one?')
    .replace(/ Safe alternatives are listed.*$/, '')
    .replace(/, but none within every limit/, ', but none fits')
    .replace(/ Tell them before ordering\./, '')
    .replace(/ Ask the user to confirm a second time.*$/, ' It needs a second yes.')
    .replace(/ Tell the user\.| Ask the user first\./, '')
    .replace(/ or ask them\./, '.')
    .replace(/ Ask the user, then call again with replace_cart: true to start over with .*$/, '')
    .replace(/, so the user must confirm a second time/, ', so I will ask you twice')
    .replace(/ Call preview_order[^.]*\./g, ' Check the order again.')
    .replace(
      /^That confirmation id already placed order.*$/,
      'That one is ordered already, so nothing was ordered twice.',
    )
    .replace(/ If that was about somebody else, the user can take it off.*$/, '')
    .replace(/which (?:the|this) user must avoid/g, 'which you avoid')
    .replace(/(?:the|this) user is in/g, 'you are in')
    .replace(/This user has/g, 'You have')
    .replace(/do not fit their diet/g, 'do not fit your diet')
    .replace(/(?:the|this) user's/g, 'your')
    .replace(/The user avoids/g, 'You avoid')
    .replace(/(?:the|this) user/g, 'you');
