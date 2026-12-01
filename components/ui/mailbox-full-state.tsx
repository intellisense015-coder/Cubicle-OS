import * as React from "react";
import { motion, type Variants } from "motion/react";

import { Button } from "@/components/ui/button";

export interface ActionProps {
  text: string;
  onClick: () => void;
  className?: string;
}

export interface MailboxFullStateProps {
  imageUrl: string;
  title: string;
  description: string;
  primaryAction: ActionProps;
  secondaryAction?: ActionProps;
}

export function MailboxFullState({ imageUrl, title, description, primaryAction, secondaryAction }: MailboxFullStateProps) {
  const containerVariants: Variants = {
    hidden: { opacity: 0 },
    visible: { opacity: 1, transition: { staggerChildren: 0.1 } },
  };
  const itemVariants: Variants = {
    hidden: { y: 20, opacity: 0 },
    visible: { y: 0, opacity: 1, transition: { type: "spring", stiffness: 100, damping: 12 } },
  };

  return <motion.div className="mailbox-full-state" variants={containerVariants} initial="hidden" animate="visible" aria-labelledby="mailbox-full-state-title">
    <motion.img src={imageUrl} alt="" className="mailbox-full-state-image" variants={itemVariants} />
    <motion.h2 id="mailbox-full-state-title" variants={itemVariants}>{title}</motion.h2>
    <motion.p variants={itemVariants}>{description}</motion.p>
    <motion.div className="mailbox-full-state-actions" variants={itemVariants}>
      {secondaryAction ? <Button variant="ghost" className={`mailbox-full-state-secondary ${secondaryAction.className || ""}`} onClick={secondaryAction.onClick}>
        {secondaryAction.text}
      </Button> : null}
      <Button className={`mailbox-full-state-primary ${primaryAction.className || ""}`} onClick={primaryAction.onClick}>
        {primaryAction.text}
      </Button>
    </motion.div>
  </motion.div>;
}
