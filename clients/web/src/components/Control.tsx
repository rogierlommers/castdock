import type { ButtonHTMLAttributes, ReactNode } from "react";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

export function Button({ className = "", type = "button", ...props }: ButtonProps) {
  return <button className={`control button ${className}`.trim()} type={type} {...props} />;
}

interface IconButtonProps extends Omit<ButtonProps, "aria-label"> {
  children: ReactNode;
  label: string;
}

export function IconButton({ children, className = "", label, ...props }: IconButtonProps) {
  return (
    <Button
      aria-label={label}
      className={`icon-control ${className}`.trim()}
      {...props}
    >
      {children}
    </Button>
  );
}
